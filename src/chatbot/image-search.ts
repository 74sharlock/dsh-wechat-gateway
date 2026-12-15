/**
 * 图片工具公共能力：类型嗅探、尺寸解析、从 HTML 提取图片地址、按 URL 抓图。
 *
 * 纯搬移，未改逻辑。
 */







export * from "./types.js";
export * from "../chatbot/memory.js";
export * from "../chatbot/config.js";
export * from "../chatbot/contacts.js";
export * from "../chatbot/prompt.js";

/** 按文件头判断是不是图片（content-type 不可信：很多图床给 octet-stream）。 */
export function detectImageType(buf: Buffer): string | undefined {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}

/** 从图片字节里读宽高（用于判断是不是缩略图）。 */
export function imagePixelSize(buf: Buffer): { width: number; height: number } | undefined {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 10 && buf.toString("ascii", 0, 3) === "GIF") {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
  }
  return undefined;
}

/** 从 HTML 里抽候选图片地址（og:image 优先，其次 <img src / data-src>），相对路径转绝对。 */
export function extractImageUrls(html: string, baseUrl: string): string[] {
  const found: string[] = [];
  const push = (raw?: string | null) => {
    if (!raw) return;
    const value = raw.trim().replace(/^['"]|['"]$/g, "");
    if (!value || value.startsWith("data:")) return;
    if (ICON_HINTS.test(value)) return;
    try {
      const abs = new URL(value, baseUrl).toString();
      if (!/^https?:/i.test(abs)) return;
      if (!found.includes(abs)) found.push(abs);
    } catch {
      /* 非法地址忽略 */
    }
  };
  // og:image / twitter:image
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image)["'][^>]*>/gi)) {
    const content = m[0].match(/content=["']([^"']+)["']/i);
    push(content?.[1]);
  }
  // <img src=...> 与常见的懒加载属性
  for (const m of html.matchAll(/<img[^>]+>/gi)) {
    const tag = m[0];
    const src =
      tag.match(/\ssrc=["']([^"']+)["']/i)?.[1] ??
      tag.match(/\sdata-src=["']([^"']+)["']/i)?.[1] ??
      tag.match(/\ssrcset=["']([^"'\s]+)/i)?.[1];
    push(src);
    if (found.length >= 30) break;
  }
  return found;
}

/**
 * 从一个 URL 取图片字节。
 * - content-type 是 image/*：直接返回；
 * - 是 HTML：抓页面里的主图再下载；
 * - 其他：报错。
 */
export async function fetchImageBytes(
  url: string,
  opts: { timeoutMs?: number } = {}
): Promise<
  | { ok: true; buffer: Buffer; mediaType: string; resolvedFrom: string }
  | { ok: false; error: string; candidates?: string[] }
> {
  const timeoutMs = opts.timeoutMs ?? 20000;
  const load = async (target: string) => {
    const res = await fetch(target, {
      headers: { "user-agent": IMAGE_UA, referer: new URL(target).origin },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    return res;
  };

  let first: Response;
  try {
    first = await load(url);
  } catch (err) {
    return { ok: false, error: `请求失败：${err instanceof Error ? err.message : String(err)}` };
  }
  if (!first.ok) return { ok: false, error: `HTTP ${first.status}` };

  const contentType = (first.headers.get("content-type") ?? "").toLowerCase();
  const headBytes = Buffer.from(await first.arrayBuffer());
  // ⚠️ content-type 不可信（sohu/duitang 等图床会给 application/octet-stream），
  // 以**文件头**为准判断是不是图片（实测：只认 content-type 会漏掉一半图源）
  const sniffed = detectImageType(headBytes);
  if (sniffed || contentType.startsWith("image/")) {
    const mediaType = sniffed ?? contentType.split(";")[0];
    if (!isSendableImageType(mediaType)) {
      return { ok: false, error: `这张是 ${mediaType}，微信发不了（只支持 png/jpg/gif/webp），换一张` };
    }
    if (headBytes.length === 0) return { ok: false, error: "图片是 0 字节" };
    const demoji = imagePixelSize(headBytes);
    if (demoji && Math.min(demoji.width, demoji.height) < MIN_PIXEL_SIDE) {
      return {
        ok: false,
        error: `这张只有 ${demoji.width}×${demoji.height}，太小了（长边至少 ${MIN_PIXEL_SIDE}），换一张`,
      };
    }
    return { ok: true, buffer: headBytes, mediaType, resolvedFrom: url };
  }
  if (headBytes.length > 0 && (contentType.includes("html") || contentType.includes("text") || contentType === "")) {
    first = undefined as never; // 已读过 body，下面用 headBytes 当 HTML
  }
  if (!contentType.includes("html") && !contentType.includes("text") && headBytes.length === 0) {
    return { ok: false, error: `这个地址不是图片也不是网页（content-type: ${contentType || "未知"}）` };
  }

  const html = headBytes.toString("utf-8");
  const candidates = extractImageUrls(html, url);
  if (candidates.length === 0) return { ok: false, error: "这个页面里没找到图片" };

  // 候选全部拉一遍，挑出真正的图（⚠️ 只取"第一个能下的"会抓到广告图/角标，
  // aigei 抓到 apk 下载图、huitu 抓到 1KB 的 new.gif）
  const MIN_BYTES = 8 * 1024;
  const picked: Array<{ buffer: Buffer; mediaType: string; from: string; index: number }> = [];
  for (let index = 0; index < Math.min(candidates.length, 10); index++) {
    const candidate = candidates[index];
    try {
      const res = await load(candidate);
      if (!res.ok) continue;
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      const buffer = Buffer.from(await res.arrayBuffer());
      const sniffed = detectImageType(buffer);
      if (!sniffed && !ct.startsWith("image/")) continue;
      const mediaType = sniffed ?? ct.split(";")[0];
      if (!isSendableImageType(mediaType)) continue; // heif/avif 之类跳过
      if (buffer.length < MIN_BYTES) continue; // 图标/占位图
      const dims = imagePixelSize(buffer);
      if (dims && Math.min(dims.width, dims.height) < MIN_PIXEL_SIDE) continue; // 缩略图跳过
      picked.push({ buffer, mediaType, from: candidate, index });
    } catch {
      /* 下一张 */
    }
  }
  if (picked.length === 0) {
    return {
      ok: false,
      error: `页面里找到 ${candidates.length} 个图片地址，但没有一张能下载成可用的图（可能有防盗链）`,
      candidates: candidates.slice(0, 10),
    };
  }
  // og:image（候选第一位）成功就直接用它；否则选体积最大的一张当主图
  // og:image（页面自己声明的主题图）优先；没有才退回到「体积最大」的候选
  // （实测：huitu 站按体积选会选到推荐位的大图，不是主题图）
  const ogPick = picked.find((p) => p.index === 0);
  const best = ogPick ?? picked.reduce((a, b) => (b.buffer.length > a.buffer.length ? b : a));
  return { ok: true, buffer: best.buffer, mediaType: best.mediaType, resolvedFrom: best.from };
}

/** 常见的小图标/装饰图特征，抓主图时跳过。 */
const ICON_HINTS =
  /(sprite|favicon|\.svg|icon[-_.]|logo[-_.]|avatar|1x1|pixel|spacer|blank\.(gif|png)|new\.gif|appdown|app\/apk|download[-_.]?btn|banner|placeholder|loading|spinner|thumb|\/ads?[-_.]|\/adv?)/i;

export const IMAGE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

/** 微信能正常发送/显示的图片类型（heif/avif 这些会发不出去，直接跳过）。 */
export const WEB_SAFE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** 归一化 content-type 并判断是否可用。 */
export function isSendableImageType(contentType: string): boolean {
  const base = contentType.split(";")[0].trim().toLowerCase();
  if (WEB_SAFE_IMAGE_TYPES.has(base)) return true;
  // jpg / pjpeg 之类的别名
  return base === "image/jpg" || base === "image/pjpeg";
}

/** 太小的图（缩略图/小 icon）直接判不合格。 */
export const MIN_PIXEL_SIDE = 320;
