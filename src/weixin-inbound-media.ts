/**
 * 微信**入站**图片下载解密）
 *
 * 为什么自己写：上游 SDK 的入站下载入口都牵连可选宿主包，本工程不引入，
 * 只复用其中两个不牵连的纯函数原件（AES 解密、CDN 下载地址拼接），
 * 其余按协议算法实现（优先 full_url、GET 取密文再解密）。
 *
 * iLink 入站图片消息形状（item.type === 2）：
 *   { image_item: { media: { encrypt_query_param, aes_key, full_url? }, aeskey?, width?, height?, ... } }
 *   key 优先取 image_item.aeskey（16 字节 hex），否则 media.aes_key（base64）。
 */
import {
  buildCdnDownloadUrl,
} from "@tencent-weixin/openclaw-weixin/dist/src/cdn/cdn-url.js";
import { decryptAesEcb } from "@tencent-weixin/openclaw-weixin/dist/src/cdn/aes-ecb.js";

/** 默认 CDN 基址（与发图链路用的同一个）。 */
const DEFAULT_CDN_BASE = "https://novac2c.cdn.weixin.qq.com/c2c";

export interface InboundImageMedia {
  /** 加密后的下载参数 */
  encryptQueryParam?: string;
  /** base64 形态的 aes_key（media.aes_key） */
  aesKeyBase64?: string;
  /** 图片级别的 aeskey（16 字节 hex 字符串） */
  aesKeyHex?: string;
  /** 服务端直接给的下载地址（优先） */
  fullUrl?: string;
}

export type InboundMediaErrorCode =
  | "E_NO_PARAM" /** 既没有 encrypt_query_param 也没有 full_url */
  | "E_BAD_KEY" /** aes_key 解不出 16 字节 */
  | "E_DOWNLOAD" /** CDN 下载失败 */
  | "E_DECRYPT" /** 解密失败 */
  | "E_EMPTY"; /** 解出来是空 */

export interface InboundImageResult {
  ok: boolean;
  buffer?: Buffer;
  error?: string;
  code?: InboundMediaErrorCode;
  /** 实际用的下载地址（排错用） */
  url?: string;
  /** 密文/明文长度（排错用） */
  cipherBytes?: number;
  plainBytes?: number;
}

/**
 * 把 CDNMedia.aes_key 解析成 16 字节 AES key。
 * 两种编码（与 SDK pic-decrypt.parseAesKey 一致）：
 *   - base64(16 字节原始 key)            ← 图片常见
 *   - base64(32 个 hex 字符的字符串)      ← 文件/语音/视频
 */
export function parseAesKey(aesKeyBase64: string): { ok: true; key: Buffer } | { ok: false; error: string } {
  let decoded: Buffer;
  try {
    decoded = Buffer.from(aesKeyBase64, "base64");
  } catch (err) {
    return { ok: false, error: `aes_key base64 解码失败：${err instanceof Error ? err.message : String(err)}` };
  }
  if (decoded.length === 16) return { ok: true, key: decoded };
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString("ascii"))) {
    return { ok: true, key: Buffer.from(decoded.toString("ascii"), "hex") };
  }
  return {
    ok: false,
    error: `aes_key 解出来是 ${decoded.length} 字节（既不是 16 字节 key 也不是 32 字符 hex）`,
  };
}

/** 由 image_item 的字段推导出 base64 形态的 aes_key。 */
export function resolveAesKeyBase64(media: InboundImageMedia): string | undefined {
  if (media.aesKeyHex && /^[0-9a-fA-F]{32}$/.test(media.aesKeyHex)) {
    // hex 字符串 → base64（SDK downloadMediaFromItem 的做法）
    return Buffer.from(media.aesKeyHex, "hex").toString("base64");
  }
  return media.aesKeyBase64;
}

/**
 * 下载并解密一张入站图片。永不抛错，失败走返回值 + 明确 code。
 */
export async function downloadInboundImage(
  media: InboundImageMedia,
  opts: { cdnBaseUrl?: string; timeoutMs?: number } = {}
): Promise<InboundImageResult> {
  const cdnBaseUrl = opts.cdnBaseUrl ?? DEFAULT_CDN_BASE;
  const timeoutMs = opts.timeoutMs ?? 20000;
  const queryParam = media.encryptQueryParam?.trim();
  const fullUrl = media.fullUrl?.trim();
  if (!queryParam && !fullUrl) {
    return { ok: false, code: "E_NO_PARAM", error: "既没有 encrypt_query_param 也没有 full_url" };
  }

  const aesBase64 = resolveAesKeyBase64(media);
  let url = fullUrl ?? "";
  if (!url && queryParam) {
    try {
      url = buildCdnDownloadUrl(queryParam, cdnBaseUrl);
    } catch (err) {
      return { ok: false, code: "E_DOWNLOAD", error: `构造下载地址失败：${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // 有 key → 解密；没有 key 按明文下载（与 SDK downloadPlainCdnBuffer 对齐）
  let key: Buffer | undefined;
  if (aesBase64) {
    const parsed = parseAesKey(aesBase64);
    if (!parsed.ok) return { ok: false, code: "E_BAD_KEY", error: parsed.error, url };
    key = parsed.key;
  }

  let cipher: Buffer;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        code: "E_DOWNLOAD",
        error: `CDN 下载 ${res.status} ${res.statusText}${body ? `：${body.slice(0, 200)}` : ""}`,
        url,
      };
    }
    cipher = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    return {
      ok: false,
      code: "E_DOWNLOAD",
      error: `CDN 下载失败：${err instanceof Error ? err.message : String(err)}`,
      url,
    };
  }
  if (cipher.length === 0) {
    return { ok: false, code: "E_EMPTY", error: "CDN 返回 0 字节", url, cipherBytes: 0 };
  }

  if (!key) {
    return { ok: true, buffer: cipher, url, cipherBytes: cipher.length, plainBytes: cipher.length };
  }

  try {
    const plain = decryptAesEcb(cipher, key);
    if (plain.length === 0) {
      return { ok: false, code: "E_EMPTY", error: "解密后 0 字节", url, cipherBytes: cipher.length };
    }
    return { ok: true, buffer: plain, url, cipherBytes: cipher.length, plainBytes: plain.length };
  } catch (err) {
    return {
      ok: false,
      code: "E_DECRYPT",
      error: `解密失败：${err instanceof Error ? err.message : String(err)}`,
      url,
      cipherBytes: cipher.length,
    };
  }
}

/** 从解出来的字节猜图片媒体类型（iLink 一般就 png/jpeg）。 */
export function sniffImageMediaType(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return "image/png";
}

/** 媒体类型 → 文件扩展名。 */
export function extForMediaType(mediaType: string): string {
  if (mediaType === "image/jpeg") return ".jpg";
  if (mediaType === "image/gif") return ".gif";
  if (mediaType === "image/webp") return ".webp";
  return ".png";
}
