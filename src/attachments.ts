/**
 * 出站附件归一化（微信发图/发文件用）。
 *
 * 附件参数只有一套方言：模型在不同渠道之间切换时，
 * 不用重新学一套参数写法。
 *
 * 全部校验都在这里做（数量/大小/扩展名/来源互斥），错误**如实返回**而非静默丢弃。
 */
import { statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { OutboundAttachment } from "./types.js";

/** 附件硬上限：数量与单件字节数（企业邮箱/微信常规容忍范围内）。 */
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** 允许的附件扩展名白名单（不区分大小写）。 */
export const ALLOWED_ATTACHMENT_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg",
  ".pdf", ".txt", ".md", ".csv", ".json", ".log", ".html",
  ".zip", ".docx", ".xlsx", ".pptx",
]);

/** 附件来源方言（五种来源互斥，与发送工具的 schema 同构）。 */
export interface RawAttachment {
  kind?: "image" | "file";
  path?: string;
  url?: string;
  base64?: string;
  sessionImage?: boolean;
  attachmentId?: string;
  fileName?: string;
  caption?: string;
}

/** DSH 工具参数 schema（发送工具共用同一份，保持方言统一）。 */
export const ATTACHMENTS_PARAM = {
  type: "array" as const,
  description:
    `附件列表（图片或文件，最多 ${MAX_ATTACHMENTS} 个，单个 ≤10MB）。每条来源五选一：` +
    `path=本地文件绝对路径 / url=http(s) 远程地址（自动下载后发送）/ base64=内联内容（必须配 fileName）；` +
    `sessionImage 与 attachmentId 当前在网关通道**未支持**（传了会如实报错，不静默丢弃）。` +
    `文件可带 caption 说明文字。`,
  items: {
    type: "object" as const,
    additionalProperties: false,
    properties: {
      kind: {
        type: "string" as const,
        enum: ["image", "file"],
        description: "（必填）附件类型：image=图片，file=文件",
      },
      path: { type: "string" as const, description: "本地文件绝对路径（与 url/base64 互斥）" },
      url: { type: "string" as const, description: "http/https 远程地址，自动下载后发送（与 path/base64 互斥）" },
      base64: { type: "string" as const, description: "内联 base64 内容，必须配 fileName（与 path/url 互斥）" },
      sessionImage: {
        type: "boolean" as const,
        description: "true=引用本会话最近一张图片（网关通道暂不支持，传了会如实报错）",
      },
      attachmentId: {
        type: "string" as const,
        description: "本会话图片的附件 id（网关通道暂不支持，传了会如实报错）",
      },
      fileName: { type: "string" as const, description: "目标文件名（base64 来源必填；path/url 缺省自动推断）" },
      caption: { type: "string" as const, description: "说明文字（追加到消息正文末尾）" },
    },
  },
};

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface NormalizedAttachments {
  value: OutboundAttachment[];
  captions: string[];
}

export async function normalizeAttachments(
  raw: RawAttachment[]
): Promise<{ ok: true; value: OutboundAttachment[]; captions: string[] } | { ok: false; error: string }> {
  if (raw.length > MAX_ATTACHMENTS) {
    return { ok: false, error: `附件数量超限：${raw.length} > ${MAX_ATTACHMENTS}` };
  }

  const value: OutboundAttachment[] = [];
  const captions: string[] = [];

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const slot = `附件 #${i + 1}`;
    const sources = [
      item.path ? "path" : "",
      item.url ? "url" : "",
      item.base64 ? "base64" : "",
      item.sessionImage ? "sessionImage" : "",
      item.attachmentId ? "attachmentId" : "",
    ].filter(Boolean);

    if (sources.length !== 1) {
      return {
        ok: false,
        error: `${slot}：必须且只能指定一种来源（path/url/base64/sessionImage/attachmentId），实际给了 ${sources.length} 种${sources.length ? `（${sources.join("+")}）` : ""}`,
      };
    }

    const source = sources[0];
    if (source === "sessionImage" || source === "attachmentId") {
      return {
        ok: false,
        error:
          `${slot}：网关通道暂不支持 ${source}（会话图片引用只在渠道体系接入后可用）。` +
          `请改用 path / url / base64 传图`,
      };
    }

    if (item.caption) captions.push(`${slot}：${item.caption}`);

    if (source === "path") {
      const filePath = item.path as string;
      let stat;
      try {
        stat = statSync(filePath);
      } catch (err) {
        return { ok: false, error: `${slot}：路径不可读（${describeError(err)}）：${filePath}` };
      }
      if (!stat.isFile()) return { ok: false, error: `${slot}：不是文件：${filePath}` };
      if (stat.size > MAX_ATTACHMENT_BYTES) {
        return {
          ok: false,
          error: `${slot}：文件 ${(stat.size / 1024 / 1024).toFixed(1)}MB 超过上限 ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB：${filePath}`,
        };
      }
      const ext = extname(filePath).toLowerCase();
      if (!ALLOWED_ATTACHMENT_EXTS.has(ext)) {
        return {
          ok: false,
          error: `${slot}：扩展名 ${ext || "(无)"} 不在允许列表（${[...ALLOWED_ATTACHMENT_EXTS].join(" ")}）`,
        };
      }
      value.push({ filename: item.fileName || basename(filePath), path: filePath });
      continue;
    }

    if (source === "url") {
      const url = item.url as string;
      let bytes: Buffer;
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) {
          return { ok: false, error: `${slot}：下载失败 HTTP ${response.status}：${url}` };
        }
        const declared = Number(response.headers.get("content-length") ?? "0");
        if (declared > MAX_ATTACHMENT_BYTES) {
          return {
            ok: false,
            error: `${slot}：远端文件 ${(declared / 1024 / 1024).toFixed(1)}MB 超过上限 ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB`,
          };
        }
        bytes = Buffer.from(await response.arrayBuffer());
      } catch (err) {
        return { ok: false, error: `${slot}：下载失败（${describeError(err)}）：${url}` };
      }
      if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
        return {
          ok: false,
          error: `${slot}：远端文件超过上限 ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB：${url}`,
        };
      }
      const guessName = item.fileName || basename(new URL(url).pathname) || "attachment";
      const ext = extname(guessName).toLowerCase();
      if (!ALLOWED_ATTACHMENT_EXTS.has(ext)) {
        return { ok: false, error: `${slot}：扩展名 ${ext || "(无)"} 不在允许列表：${guessName}` };
      }
      value.push({ filename: guessName, content: bytes });
      continue;
    }

    // base64
    const name = item.fileName;
    if (!name) return { ok: false, error: `${slot}：base64 来源必须提供 fileName` };
    const ext = extname(name).toLowerCase();
    if (!ALLOWED_ATTACHMENT_EXTS.has(ext)) {
      return { ok: false, error: `${slot}：扩展名 ${ext || "(无)"} 不在允许列表：${name}` };
    }
    const bytes = Buffer.from(item.base64 as string, "base64");
    if (bytes.byteLength === 0) return { ok: false, error: `${slot}：base64 解码为空` };
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      return {
        ok: false,
        error: `${slot}：解码后 ${(bytes.byteLength / 1024 / 1024).toFixed(1)}MB 超过上限 ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB`,
      };
    }
    value.push({ filename: name, content: bytes });
  }

  return { ok: true, value, captions };
}
