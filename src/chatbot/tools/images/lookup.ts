/** 图片查询工具：找图、搜图、看图。 */
/** 聊天人格工具：find_images / look_image / delete_image / send_image / save_image。 */
/**
 * 从 chatbot/wechat 主文件拆出的模块：registerChatTools
 *
 * 纯搬移，未改逻辑。
 */
import { existsSync, readFileSync } from "node:fs";

import { resolve, sep } from "node:path";


import type { Agent } from "@deepseek-ai/dsh-agent";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { sniffImageMediaType } from "../../../weixin-inbound-media.js";

import { IMAGE_UA } from "../../../chatbot/image-search.js";

export * from "../../types.js";
export * from "../../../chatbot/memory.js";
export * from "../../../chatbot/config.js";
import { loadChatbotConfig, userLabel } from "../../../chatbot/config.js";
export * from "../../../chatbot/contacts.js";
export * from "../../../chatbot/prompt.js";
export * from "../../../chatbot/image-search.js";
export * from "../../../chatbot/agent.js";
export * from "../../../chatbot/bot.js";
import type { ChatToolDeps } from "../../types.js";


import { extractImageUrls } from "../../../chatbot/image-search.js";

import type { ToolRegisterApi } from "../tool-ctx.js";


export function registerFindImages(tools: ToolRegisterApi, _deps: ChatToolDeps, _agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "find_images",
      description:
        "列出一个网页里可选的图片地址（含 og:image 主图与页面配图）。" +
        `想给${userLabel()}发某张图时，先列出候选，再用 save_image 存下来、send_image 发出去。`,
      parameters: {
        url: { type: "string", required: true, description: "网页地址（http/https）" },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ok: { type: "boolean", required: true },
            list: { type: "string", required: true },
            error: { type: "string", required: true },
          },
        },
        render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args: { url: string }) {
        const url = String(args.url ?? "").trim();
        if (!/^https?:\/\//i.test(url)) return { ok: false, list: "", error: "只支持 http/https 地址" };
        try {
          const res = await fetch(url, {
            headers: { "user-agent": IMAGE_UA },
            signal: AbortSignal.timeout(20000),
            redirect: "follow",
          });
          if (!res.ok) return { ok: false, list: "", error: `HTTP ${res.status}` };
          const html = await res.text();
          const list = extractImageUrls(html, url);
          if (list.length === 0) return { ok: false, list: "", error: "这个页面里没找到图片" };
          return { ok: true, list: list.slice(0, 10).map((u, i) => `${i + 1}. ${u}`).join("\n"), error: "" };
        } catch (err) {
          return { ok: false, list: "", error: `读取页面失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
      presentCall: () => ({ card: "generic", title: "Find images", kind: "other" }),
    })
  )
}

export function registerLookImage(tools: ToolRegisterApi, deps: ChatToolDeps, agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "look_image",
      description:
        `打开一张本地图片看一眼——你会真正看到画面内容。**发图给${userLabel()}前必须先用它自检**：` +
        "确认画面对得上他要的东西再发；不对就 delete_image 删掉、换一张重找。",
      parameters: {
        path: { type: "string", required: true, description: "图片路径（必须在 chatbot 工作目录内）" },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ok: { type: "boolean", required: true },
            path: { type: "string", required: true },
            detail: { type: "string", required: true },
            image: {
              type: "object",
              additionalProperties: true,
              properties: {
                attachmentId: { type: "string" },
                mediaType: { type: "string" },
                bytes: { type: "number" },
                width: { type: "number" },
                height: { type: "number" },
                name: { type: "string" },
              },
            },
          },
        },
        render: (_args: unknown, value: unknown) => {
          const v = value as { ok?: boolean; detail?: string; path?: string; image?: Record<string, unknown> };
          if (!v?.ok || !v.image) return [{ type: "text", text: String(v?.detail ?? "图片加载失败") }];
          return [
            { type: "text", text: String(v.detail ?? "") },
            // 类型上 ImageAttachmentRef 是内部品牌类型，这里字段已按它构造（见 execute）
            { type: "image", attachment: v.image as never },
          ];
        },
      },
      async execute(args: { path: string }) {
        const config = loadChatbotConfig();
        const raw = String(args.path ?? "").trim();
        if (!raw) return { ok: false, path: "", detail: "空路径" };
        const target = resolve(config.workDir, raw);
        const root = resolve(config.workDir);
        if (target !== root && !target.startsWith(root + sep)) {
          return { ok: false, path: "", detail: `只能看 ${root} 目录里的图` };
        }
        if (!existsSync(target)) return { ok: false, path: target, detail: "文件不存在" };
        const data = readFileSync(target);
        const mediaType = sniffImageMediaType(data);
        const store = (deps.hostCtx?.get?.("attachments") ??
          (agent as unknown as { ctx?: { get?: (n: string) => unknown } }).ctx?.get?.("attachments")) as
          | {
              saveImage?: (input: { data: Buffer; mediaType: string; name?: string }) => Promise<{
                attachmentId?: string;
                mediaType?: string;
                bytes?: number;
                width?: number;
                height?: number;
                name?: string;
              }>;
            }
          | undefined;
        if (!store?.saveImage) return { ok: false, path: target, detail: "附件服务不可用，看不了图" };
        try {
          const ref = await store.saveImage({ data, mediaType, name: target.split(/[\\/]/).pop() });
          if (!ref.attachmentId) {
            return { ok: false, path: target, detail: "附件服务没有返回 attachmentId" };
          }
          // 返回值必须是纯 JSON（undefined 会让工具结果被判 invalid）
          const image: Record<string, string | number> = {
            attachmentId: String(ref.attachmentId),
            mediaType: String(ref.mediaType ?? mediaType),
            bytes: Number(ref.bytes ?? data.length),
          };
          if (typeof ref.width === "number") image.width = ref.width;
          if (typeof ref.height === "number") image.height = ref.height;
          if (typeof ref.name === "string" && ref.name) image.name = ref.name;
          const dims =
            typeof ref.width === "number" && typeof ref.height === "number"
              ? `${ref.width}×${ref.height}`
              : "尺寸未知";
          return {
            ok: true,
            path: target,
            detail: `图片已加载：${dims}（${Math.round(Number(image.bytes) / 1024)}KB）`,
            image,
          };
        } catch (err) {
          return { ok: false, path: target, detail: `加载图片失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
      presentCall: () => ({ card: "generic", title: "Look image", kind: "other" }),
    })
  )
}
