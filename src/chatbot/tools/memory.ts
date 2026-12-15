/** 聊天人格工具：remember / recall。 */
/**
 * 从 chatbot/wechat 主文件拆出的模块：registerChatTools
 *
 * 纯搬移，未改逻辑。
 */


import { deleteEntryById, updateEntryById } from "../../memory.js";

import type { Agent } from "@deepseek-ai/dsh-agent";
import { defineTool } from "@deepseek-ai/dsh-tools";



export * from "../types.js";
export * from "../../chatbot/memory.js";
export * from "../../chatbot/config.js";
import { loadChatbotConfig, userLabel } from "../../chatbot/config.js";
import { appendMemory, locateMemoryEntry, recallMemory } from "../../chatbot/memory.js";
export * from "../../chatbot/contacts.js";
export * from "../../chatbot/prompt.js";
export * from "../../chatbot/image-search.js";
export * from "../../chatbot/agent.js";
export * from "../../chatbot/bot.js";
import type { ChatToolDeps } from "../types.js";



import type { ToolRegisterApi } from "./tool-ctx.js";

export function registerRemember(tools: ToolRegisterApi, _deps: ChatToolDeps, _agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "remember",
      description:
        `管理长期记忆。action=add（默认）记一条新的；action=replace 改掉记错的那条（用 match 定位）；` +
        `action=remove 删掉不想要的那条。core=true 写进核心记忆（每轮都会带上，只放最重要的、` +
        `${userLabel()}明确说是关键记忆/铁律的）；core=false（默认）写进分类记忆，需要时用 recall 查。` +
        "完全相同的内容不会重复记。",
      parameters: {
        action: {
          type: "string",
          enum: ["add", "replace", "remove"],
          description: "add 新增（默认）/ replace 替换 / remove 删除",
        },
        text: { type: "string", description: "add 与 replace 必填：要记住或替换成的内容" },
        match: {
          type: "string",
          description: "replace 与 remove 必填：能唯一定位旧条目的片段（几个字即可，命中多条会提示给长一点）",
        },
        core: { type: "boolean", description: "是否写进核心记忆（关键记忆/铁律）；缺省 false" },
        tag: { type: "string", description: `分类记忆的分类名（如 ${userLabel()}喜好/项目事实），缺省 notes` },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ok: { type: "boolean", required: true },
            action: { type: "string", required: true },
            file: { type: "string", required: true },
            message: { type: "string", required: true },
          },
        },
        render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args: { action?: string; text?: string; match?: string; core?: boolean; tag?: string }) {
        const config = loadChatbotConfig();
        const action = String(args.action ?? "add");
        const text = String(args.text ?? "").trim();

        if (action === "replace" || action === "remove") {
          const found = locateMemoryEntry(config, String(args.match ?? ""));
          if ("error" in found) return { ok: false, action, file: "", message: found.error };
          const result =
            action === "replace"
              ? await updateEntryById(found.file, found.id, text, config.workDir)
              : await deleteEntryById(found.file, found.id, config.workDir);
          return {
            ok: result.ok,
            action,
            file: result.ok ? found.file : "",
            message: result.message ?? (action === "replace" ? "已替换那条记忆" : "已删除那条记忆"),
          };
        }

        if (!text) return { ok: false, action, file: "", message: "add 需要提供 text" };
        const saved = await appendMemory(config, text, { core: args.core === true, tag: args.tag });
        return {
          ok: saved.saved,
          action,
          file: saved.file,
          message: saved.message ?? (saved.duplicate ? "这条已经记过了" : "已记住"),
        };
      },
      presentCall: () => ({ card: "generic", title: "Write memory", kind: "other" }),
    })
  )
}

export function registerRecall(tools: ToolRegisterApi, _deps: ChatToolDeps, _agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "recall",
      description:
        "查长期记忆。三种取法：id（展开注入摘要里提到的那一条）、tag（只查某个分类）、" +
        "keyword（跨全部记忆按关键字找）。不确定的事先查，不要编。",
      parameters: {
        id: { type: "string", description: "条目 id（摘要注入时形如 [3f8a2c1d]）；传了就只展开这一条" },
        tag: { type: "string", description: "只查这个分类（对应「记忆分类」里列出的名字）" },
        keyword: { type: "string", description: "关键字；不传 id/tag 时用它跨全部记忆搜索" },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            found: { type: "boolean", required: true },
            matches: { type: "string", required: true },
          },
        },
        render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args: { id?: string; tag?: string; keyword?: string }) {
        const config = loadChatbotConfig();
        const matches = recallMemory(config, {
          id: args.id,
          tag: args.tag,
          keyword: args.keyword,
        });
        return { found: matches.length > 0, matches };
      },
      presentCall: () => ({ card: "generic", title: "Recall memory", kind: "other" }),
    })
  )
}
