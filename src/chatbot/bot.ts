/**
 * bot 的创建与查询：当前 bot 由 bot.json 里的会话 id 决定，只有一个。
 */
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";


import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";



export * from "./types.js";
export * from "../chatbot/memory.js";
export * from "../chatbot/config.js";
import { ensureWorkDirs, loadChatbotConfig, writeBotSession } from "../chatbot/config.js";
export * from "../chatbot/contacts.js";
export * from "../chatbot/prompt.js";
export * from "../chatbot/image-search.js";
export * from "../chatbot/agent.js";
import type { ChatBotEntry, ChatbotConfig, CreateBotResult } from "./types.js";

import { resolveChatAgentOptions } from "./agent.js";
import { sleep } from "./util.js";
import { botDataRoot, personaFilePath } from "../config-api.js";

/**
 * 从用户的描述里抽人格名。
 * 支持：「你叫某某」「你的名字是X」「名字：X」「你叫X，…」
 */
/**
 * 当前 bot：只有一个，会话 id 来自数据目录的 bot.json。
 *
 * 名字取插件配置（只用于提示词注入），人格文件名取会话 id —— 两者刻意解耦：
 * 用户改名不需要动文件，也不会因为人格里另起一个名字而对不上。
 */
export function activeBotEntry(config: ChatbotConfig): ChatBotEntry | undefined {
  const sessionId = config.sessionId.trim();
  if (!sessionId) return undefined;
  return {
    name: config.botName,
    sessionId,
    personaFile: personaFileOf(sessionId),
  };
}

/**
 * 新建 bot：建 DSH 会话（cwd=数据目录）→ 记下会话 id → 建空人格文件。
 *
 * 人格内容不在建 bot 时收集：用户之后在插件配置里写，这里只保证文件存在，
 * 免得「人格文件不存在」被当成异常状态。
 */
export async function createBot(
  ctx: Context,
  opts: { persona?: string } = {}
): Promise<CreateBotResult> {
  const config = loadChatbotConfig();
  if (config.sessionId.trim()) {
    return {
      ok: false,
      error:
        "bot 已存在。需要修改人格请到插件配置里改；需要重建请按配置里的「如何删除 bot？」清掉后再建。",
    };
  }
  ensureWorkDirs(config);

  const sessionId = `session-${randomUUID()}`;
  // 没有模型就别建会话：系统提示词里的 {{model}} 变量没值，
  // 建出来也会每轮报错，用户只看到「bot 不说话」。
  const agentOptions = resolveChatAgentOptions(ctx, config);
  if (!agentOptions.model) {
    return { ok: false, error: "还没选模型：请在插件配置里选择 provider 与模型后再创建 bot" };
  }

  let handle: { agent: Agent; dispose: () => Promise<void> } | undefined;
  try {
    const agents = (ctx as unknown as {
      agents: {
        create: (options: Record<string, unknown>) => Promise<{ agent: Agent; dispose: () => Promise<void> }>;
      };
    }).agents;
    handle = await agents.create({
      sessionId,
      agentOptions: agentOptions as Record<string, unknown>,
      meta: { cwd: config.workDir },
    });
  } catch (err) {
    return { ok: false, error: `创建会话失败：${err instanceof Error ? err.message : String(err)}` };
  }

  // 人格文件按会话 id 命名：改名不动文件，删会话目录也不会连带误删人格
  const personaFile = personaFileOf(sessionId);
  writeFileSync(personaFile, (opts.persona ?? "").trim(), "utf-8");
  writeBotSession(sessionId);

  // 挂到 cwd 对应的工作区（否则 GUI 左侧看不到这个会话）；标题用配置里的名字
  setSessionTitle(ctx, handle.agent, config.botName || "bot");

  const attached = await attachToWorkspace(ctx, sessionId, config.workDir);
  if (!attached.ok) {
    console.warn(`[gateway] chatbot: 会话 ${sessionId} 挂接工作区失败：${attached.error ?? "未知"}`);
  }

  const bot: ChatBotEntry = { name: config.botName, sessionId, personaFile };
  return { ok: true, bot, workspaceTitle: attached.workspaceTitle, attachError: attached.ok ? undefined : attached.error };
}

/** 把用户的话投给当前聊天 agent。返回是否投递成功。 */

// ─────────────────────────── bot 自己的工具（极简：三个） ───────────────────────────

/**
 * 把新会话挂到 cwd 对应的工作区（GUI 左侧「项目」分组）。
 *
 * ⚠️ GUI 里 chatbot 分组下面是**空的**
 * —— 因为 agents.create 只建会话，**不会自动 attach 工作区**（GUI 新建会话时
 * 是 api-proxy 显式 attachSession）。会话编排插件用的是同一套做法
 * attachToWorkspace）后照做：resolveByPath → 没有就 create → attachSession，
 * 并做递增延迟重试（attach 依赖 session header 就绪，建完立刻调会竞态）。
 */
async function attachToWorkspace(
  ctx: Context,
  sessionId: string,
  cwd: string
): Promise<{ ok: boolean; workspaceTitle?: string; error?: string }> {
  const delays = [0, 300, 1000];
  let lastError = "未知错误";
  for (let i = 0; i < delays.length; i++) {
    if (i > 0) await sleep(delays[i]);
    const workspace = (ctx as unknown as {
      get?: (name: string) => unknown;
      workspaceRegistry?: unknown;
    }).get?.("workspaceRegistry") ?? (ctx as unknown as { workspaceRegistry?: unknown }).workspaceRegistry;
    const ws = workspace as
      | {
          resolveByPath?: (path: string) => Promise<{ id: string; title?: string; attachSession?: (id: string) => Promise<void> } | undefined>;
          create?: (path: string) => Promise<{ id: string; title?: string; attachSession?: (id: string) => Promise<void> }>;
        }
      | undefined;
    if (!ws || typeof ws.resolveByPath !== "function" || typeof ws.create !== "function") {
      return { ok: false, error: "workspace 服务不可用" };
    }
    try {
      let record = await ws.resolveByPath(cwd);
      if (!record) record = await ws.create(cwd);
      if (typeof record?.attachSession !== "function") {
        return { ok: false, error: "工作区缺少 attachSession 方法" };
      }
      await record.attachSession(sessionId);
      return { ok: true, workspaceTitle: record.title ?? record.id };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      // cwd 目录不存在 = 确定性失败，不重试
      if (/ENOENT|no such file or directory|not a directory/i.test(lastError)) break;
    }
  }
  return { ok: false, error: lastError };
}

/**
 * 把会话标题设成指定名字（GUI 左侧列表显示的就是它）。
 *
 * 
 * 只建会话，标题要显式调 sessionTitle.rename 才会写（GUI 新建会话也是这么做的）。
 * rename 会把标题 pin 成 user 来源，之后自动生成不会覆盖它 —— 正好是我们要的。
 */
export function setSessionTitle(ctx: Context, agent: Agent, title: string): boolean {
  try {
    const svc = (ctx as unknown as {
      sessionTitle?: {
        get?: (session: unknown) => { title?: string } | undefined;
        rename?: (session: unknown, title: string) => unknown;
      };
    }).sessionTitle;
    if (!svc || typeof svc.rename !== "function") return false;
    const current = svc.get?.(agent.session)?.title ?? "";
    if (current === title) return true; // 已是目标标题，幂等短路
    svc.rename(agent.session, title);
    return true;
  } catch (err) {
    console.warn(`[gateway] chatbot: 设置会话标题失败（${title}）：${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}


/** 人格文件路径：按会话 id 命名，改名不动文件（路径规则只在 config-api 里有一份）。 */
export function personaFileOf(sessionId: string): string {
  return personaFilePath(botDataRoot(), sessionId);
}
