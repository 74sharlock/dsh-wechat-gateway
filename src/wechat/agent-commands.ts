




import type { Agent } from "@deepseek-ai/dsh-agent";





import type { WechatBridge } from "./bridge.js";
import { listModels, setEffort, switchModel } from "./model-control.js";

/** Describe a session's status for the /status command. */
export function describeSession(this: WechatBridge, agent: Agent | undefined, sessionId: string): string {
  if (!agent) {
    return `会话 ${sessionId} 未加载（agent 不在运行）。`;
  }
  const events = this.sessionEvents(agent);
  // Find the last assistant message time and the last event time.
  let lastAssistantAt: number | null = null;
  let lastEventAt: number | null = null;
  for (const ev of events) {
    const e = ev as { type?: string; time?: number; data?: { message?: { content?: unknown[] } } };
    if (typeof e.time === "number") lastEventAt = e.time;
    if (e.type === "assistant/message") lastAssistantAt = e.time ?? lastAssistantAt;
  }
  const fmt = (t: number | null) => (t ? new Date(t).toLocaleString("zh-CN") : "—");
  const cwd = agent.session.header.cwd || "(unknown)";
  // Current model: prefer the latest logged request header, fall back to agent options.
  let modelLine = "—";
  try {
    const logged = agent.session.requestHeader?.()?.config as { provider?: string; model?: string } | undefined;
    if (logged?.model) {
      modelLine = `${logged.provider ?? "?"}/${logged.model}`;
    } else if (agent.options.model) {
      modelLine = `${agent.options.provider ?? "?"}/${agent.options.model}`;
    }
  } catch {
    if (agent.options.model) modelLine = `${agent.options.provider ?? "?"}/${agent.options.model}`;
  }
  return [
    `📌 会话 @${sessionId}`,
    `状态：${agent.status === "idle" ? "空闲" : "运行中"}`,
    `当前模型：${modelLine}`,
    `工作区：${cwd}`,
    `事件数：${events.length}`,
    `最后事件：${fmt(lastEventAt)}`,
    `最后回复：${fmt(lastAssistantAt)}`,
    `\n发 /last 查看最后回复内容，发 /model 查看可用模型。`,
  ].join("\n");
}

/** Get the last assistant reply text in a session (whole history). */
export function lastAssistantReply(this: WechatBridge, agent: Agent): string {
  const events = this.sessionEvents(agent);
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i] as { type?: string; data?: { message?: { content?: unknown[] } } };
    if (ev.type === "assistant/message" && ev.data?.message?.content) {
      const t = this.extractAssistantText(ev.data.message.content);
      if (t) return t;
    }
  }
  return "";
}

/** Get the last assistant reply text appended at or after a seq (injection point). */
export function lastAssistantReplySince(this: WechatBridge, agent: Agent, startSeq: number): string {
  const events = this.sessionEvents(agent);
  for (let i = events.length - 1; i >= startSeq; i--) {
    const ev = events[i] as { type?: string; data?: { message?: { content?: unknown[] } } };
    if (ev.type === "assistant/message" && ev.data?.message?.content) {
      const t = this.extractAssistantText(ev.data.message.content);
      if (t) return t;
    }
  }
  return "";
}

/**
 * Access the DSH command registry surface (typed loosely to avoid hard dep).
 * execute(agent, line, images, signal): images is the attachment list ([]),
 * signal is the cancellation signal.
 */
export function commandRuntime(this: WechatBridge): {
  execute: (a: Agent, l: string, images: unknown[], s: AbortSignal) => Promise<{ result?: { text?: string; kind?: string } } | undefined>;
  find: (a: Agent, name: string) => unknown;
  list: (a: Agent) => Array<{ name: string; description?: string }>;
} | null {
  const ctx = this.ctx as unknown as { commands?: unknown };
  const commands = ctx.commands as {
    execute: (a: Agent, l: string, images: unknown[], s: AbortSignal) => Promise<{ result?: { text?: string; kind?: string } } | undefined>;
    find: (a: Agent, name: string) => unknown;
    list: (a: Agent) => Array<{ name: string; description?: string }>;
  } | undefined;
  return commands ?? null;
}

/** Execute a generic DSH agent command (e.g. /agent.compact). */
export async function runAgentCommand(this: WechatBridge, agent: Agent, name: string, params: string): Promise<string> {
  const commands = commandRuntime.call(this);
  if (!commands) return "命令服务不可用（commands 未注入）。";

  // Check the command exists first.
  const def = commands.find(agent, name);
  if (!def) {
    const available = commands.list(agent).map((c) => c.name);
    return `未找到命令 /agent.${name}。\n可用命令：${available.length ? available.join(", ") : "（无）"}\n发 /show-agent-cmd 查看详情。`;
  }

  // Params: JSON string ({text:...}) is unwrapped to its text field;
  // anything else is passed through as the command's rawInput text.
  let rawInput = "";
  const p = params.trim();
  if (p) {
    if (p.startsWith("{")) {
      try {
        const obj = JSON.parse(p) as Record<string, unknown>;
        const v = obj.text ?? obj.input ?? obj.value;
        rawInput = typeof v === "string" ? v.trim() : "";
      } catch {
        rawInput = p; // malformed JSON → treat as plain text
      }
    } else {
      rawInput = p;
    }
  }

  try {
    const line = rawInput ? `/${name} ${rawInput}` : `/${name}`;
    const signal = AbortSignal.timeout(120000);
    // execute(agent, line, images, signal): 3rd arg is the image list ([]),
    // 4th is the cancellation signal. Missing [] puts signal in the images
    // slot and leaves the real signal undefined → "reading 'aborted'".
    const exec = await commands.execute(agent, line, [], signal);
    if (!exec) return `命令 /agent.${name} 未能解析执行。`;
    const text = exec.result?.text;
    if (text) return text;
    return `命令 /agent.${name} 已执行（无文本结果）。kind=${exec.result?.kind ?? "?"}`;
  } catch (err) {
    return `命令 /agent.${name} 执行失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

/** List all available DSH agent commands. */
export function listAgentCommands(this: WechatBridge, agent: Agent): string {
  const commands = commandRuntime.call(this);
  if (!commands) return "命令服务不可用（commands 未注入）。";
  const list = commands.list(agent);
  if (list.length === 0) return "该会话没有可用的 agent 命令。";
  const lines = list.map((c) => `  /${c.name}  ${c.description ?? ""}`.trim());
  return `📖 可用 agent 命令（共 ${list.length} 个）：\n\n${lines.join("\n")}\n\n用 @N /agent.命令名 执行，例如：\n  @1 /agent.compact`;
}

/** Help text for the gateway's own commands. */
export function helpText(this: WechatBridge): string {
  return (
    `📖 网关命令：\n` +
    `  @help            查看本帮助（也可发 /help、@?）\n` +
    `  @createBot        创建 bot（名字与人格在插件配置里填）\n` +
    `  （不带 @ 直接说话 = 跟当前聊天人格聊）\n` +
    `  @ls              列出会话\n` +
    `  @N 任务           注入任务到会话 N\n` +
    `  @N /status       查看会话状态\n` +
    `  @N /last         查看最后回复\n` +
    `  @N /model        列出可用模型\n` +
    `  @N /model.xxx    切换模型（provider.模型ID）\n` +
    `  @N /effort       查看当前 effort\n` +
    `  @N /effort.high  设置 effort（high/low/max/off/default）\n` +
    `  @N /agent.xxx    执行 DSH 内置命令（可带 :params）\n` +
    `  @N /show-agent-cmd 列出可用内置命令\n` +
    `  @N /collect      开启多行收集（目标=会话 N）；不带 @ 的 /collect 目标=bot（简写 /c）\n` +
    `  /s               把收集到的内容一次发出去（同 @send）\n` +
    `  /x               取消收集（同 @cancel）\n` +
    `\n可链式：@N /model.xxx /effort.high\n内置命令优先，含 /agent. 时自定义命令被忽略。`
  );
}

/**
 * Dispatch one custom-command token (zero-arg dot-style) and return the
 * result text for chain merging. Built-in /agent.* never reaches here.
 */
export async function dispatchCustomCommand(this: WechatBridge,
  agent: Agent | undefined,
  cmdToken: string,
  sessionId: string,
): Promise<string> {
  if (cmdToken === "/status") {
    this.log("matched /status");
    return describeSession.call(this, agent, sessionId);
  }
  if (cmdToken === "/last" || cmdToken === "/last-reply" || cmdToken === "/reply") {
    this.log(`matched ${cmdToken}`);
    if (!agent) return "会话未加载。";
    const reply = lastAssistantReply.call(this, agent);
    return reply ? reply : "暂无 assistant 回复。";
  }
  if (cmdToken === "/show-agent-cmd") {
    this.log("matched /show-agent-cmd");
    return agent ? listAgentCommands.call(this, agent) : "会话未加载。";
  }
  if (cmdToken === "/model") {
    this.log("matched /model");
    return listModels.call(this);
  }
  if (cmdToken.startsWith("/model.")) {
    const target = cmdToken.slice("/model.".length);
    this.log(`matched /model.${target}`);
    if (!agent) return "会话未加载，无法切换模型。";
    return switchModel.call(this, agent, target);
  }
  if (cmdToken === "/effort") {
    this.log("matched /effort");
    if (!agent) return "会话未加载。";
    return setEffort.call(this, agent, "");
  }
  if (cmdToken.startsWith("/effort.")) {
    const level = cmdToken.slice("/effort.".length).toLowerCase();
    this.log(`matched /effort.${level}`);
    if (!agent) return "会话未加载。";
    return setEffort.call(this, agent, level);
  }
  if (cmdToken === "/help") {
    return helpText.call(this);
  }
  return `未知命令：${cmdToken}\n发 /help 查看可用命令。`;
}
