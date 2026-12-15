/** 工具用到的宿主能力取用：DSH 主目录、web 服务。 */
/**
 * 从 chatbot/wechat 主文件拆出的模块：registerChatTools
 *
 * 纯搬移，未改逻辑。
 */

import { join } from "node:path";
import { homedir } from "node:os";

import type { Agent } from "@deepseek-ai/dsh-agent";




export * from "../types.js";
export * from "../../chatbot/memory.js";
export * from "../../chatbot/config.js";
export * from "../../chatbot/contacts.js";
export * from "../../chatbot/prompt.js";
export * from "../../chatbot/image-search.js";
export * from "../../chatbot/agent.js";
export * from "../../chatbot/bot.js";
import type { ChatToolDeps } from "../types.js";



/** DSH 主目录（允许用 DSH_HOME 覆盖，默认 ~/.dsh）。 */
export function dshHome(): string {
  const fromEnv = process.env.DSH_HOME?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : join(homedir(), ".dsh");
}

/** 取 host 的 web 服务（搜索/取网页）。优先 host ctx，回退 agent ctx。 */
export function resolveWebService(
  agent: Agent,
  deps: ChatToolDeps
):
  | {
      search?: (request: { query: string; maxResults?: number }) => Promise<{ sources?: unknown[]; content?: string }>;
      fetch?: (request: { url: string }) => Promise<{ content?: string; text?: string }>;
    }
  | undefined {
  const fromHost = deps.hostCtx?.get?.("web");
  if (fromHost) return fromHost as never;
  const agentGet = (agent as unknown as { ctx?: { get?: (name: string) => unknown } }).ctx?.get?.("web");
  return agentGet as never;
}

