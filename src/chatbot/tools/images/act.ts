/** 图片动作工具：删图、发图、存图。 */
/** 聊天人格工具：delete_image / send_image / save_image 等图片操作。 */
/**
 * 从 chatbot/wechat 主文件拆出的模块：registerChatTools
 *
 * 纯搬移，未改逻辑。
 */
import { existsSync, unlinkSync, writeFileSync } from "node:fs";

import { join, resolve, sep } from "node:path";


import type { Agent } from "@deepseek-ai/dsh-agent";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { extForMediaType, sniffImageMediaType } from "../../../weixin-inbound-media.js";



export * from "../../types.js";
export * from "../../../chatbot/memory.js";
export * from "../../../chatbot/config.js";
import { ensureWorkDirs, loadChatbotConfig, userLabel } from "../../../chatbot/config.js";
import { isWechatTurn } from "../../../chatbot/agent.js";
export * from "../../../chatbot/contacts.js";
export * from "../../../chatbot/prompt.js";
export * from "../../../chatbot/image-search.js";
export * from "../../../chatbot/agent.js";
export * from "../../../chatbot/bot.js";
import type { ChatToolDeps } from "../../types.js";


import { fetchImageBytes } from "../../../chatbot/image-search.js";

import type { ToolRegisterApi } from "../tool-ctx.js";


export function registerDeleteImage(tools: ToolRegisterApi, _deps: ChatToolDeps, _agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "delete_image",
      description:
        "删掉 chatbot 工作目录里的一张图。图片不符合预期时用它清理，不要在 inbox 里留垃圾 —— " +
        `这样${userLabel()}点开 inbox 只会看到你真正打算发的图。`,
      parameters: {
        path: { type: "string", required: true, description: "要删除的图片路径" },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ok: { type: "boolean", required: true },
            detail: { type: "string", required: true },
          },
        },
        render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args: { path: string }) {
        const config = loadChatbotConfig();
        const raw = String(args.path ?? "").trim();
        if (!raw) return { ok: false, detail: "空路径" };
        const target = resolve(config.workDir, raw);
        const root = resolve(config.workDir);
        if (target !== root && !target.startsWith(root + sep)) {
          return { ok: false, detail: `只能删 ${root} 目录里的图` };
        }
        if (!existsSync(target)) return { ok: false, detail: "文件不存在（可能已经删过）" };
        try {
          unlinkSync(target);
          return { ok: true, detail: "已删除" };
        } catch (err) {
          return { ok: false, detail: `删除失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
      presentCall: () => ({ card: "generic", title: "Delete image", kind: "other" }),
    })
  )
}

export function registerSendImage(tools: ToolRegisterApi, deps: ChatToolDeps, agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "send_image",
      description:
        `把一张本地图片发给${userLabel()}。只能发 chatbot 工作目录里的图片（你用 save_image 存的、或${userLabel()}发给你的 inbox 里的）。`,
      parameters: {
        path: {
          type: "string",
          required: true,
          description: "图片文件的绝对路径（必须在 chatbot 工作目录内）",
        },
      },
      output: {
        schema: {
          oneOf: [
            { type: "object", additionalProperties: false, properties: { sent: { type: "boolean", required: true, const: true } } },
            { type: "object", additionalProperties: false, properties: { sent: { type: "boolean", required: true, const: false }, error: { type: "string", required: true } } },
          ],
        },
        render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args: { path: string }): Promise<{ sent: true } | { sent: false; error: string }> {
        // 与 chat_send 同一道门禁：只有微信触发的回合才允许往外发
        if (!isWechatTurn(agent)) {
          return { sent: false, error: "本轮不是微信消息触发的，不往微信发（请在当前对话里直接回复）" };
        }
        const config = loadChatbotConfig();
        const raw = String(args.path ?? "").trim();
        if (!raw) return { sent: false, error: "空路径" };
        const target = resolve(config.workDir, raw);
        const root = resolve(config.workDir);
        if (target !== root && !target.startsWith(root + sep)) {
          return { sent: false, error: `只能发 ${root} 目录里的图片` };
        }
        if (!existsSync(target)) return { sent: false, error: `文件不存在：${target}` };
        if (!deps.sendImage) return { sent: false, error: "发图能力不可用（微信通道未就绪）" };
        const result = await deps.sendImage(target);
        return result.ok ? { sent: true } : { sent: false, error: result.error ?? "发送失败" };
      },
      presentCall: () => ({ card: "generic", title: "Send image", kind: "other" }),
    })
  )
}

export function registerSaveImage(tools: ToolRegisterApi, _deps: ChatToolDeps, _agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "save_image",
      description:
        `把网上的图片下载到 chatbot 工作目录（之后用 send_image 发给${userLabel()}）。` +
        "可以直接给图片直链，也可以给**网页地址**——我会自动从页面里找主图下载。",
      parameters: {
        url: { type: "string", required: true, description: "图片的 http/https 直链" },
      },
      output: {
        schema: {
          oneOf: [
            {
              type: "object",
              additionalProperties: false,
              properties: {
                saved: { type: "boolean", required: true, const: true },
                path: { type: "string", required: true },
                bytes: { type: "number", required: true },
              },
            },
            { type: "object", additionalProperties: false, properties: { saved: { type: "boolean", required: true, const: false }, error: { type: "string", required: true } } },
          ],
        },
        render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args: { url: string }) {
        const config = loadChatbotConfig();
        const raw = String(args.url ?? "").trim();
        if (!/^https?:\/\//i.test(raw)) return { saved: false as const, error: "只支持 http/https 地址" };
        // 网页地址也认：自动从页面里找主图再下载
        const got = await fetchImageBytes(raw);
        if (!got.ok) return { saved: false as const, error: got.error };
        const buf = got.buffer;
        if (buf.length > 10 * 1024 * 1024) return { saved: false as const, error: "图片超过 10MB" };
        ensureWorkDirs(config);
        const mediaType = sniffImageMediaType(buf);
        const file = join(config.workDir, "inbox", `saved-${Date.now()}${extForMediaType(mediaType)}`);
        writeFileSync(file, buf);
        return { saved: true as const, path: file, bytes: buf.length };
      },
      presentCall: () => ({ card: "generic", title: "Save image", kind: "other" }),
    })
  )
}
