/** 聊天人格工具：chat_send / notify_session / remind。 */
/**
 * 从 chatbot/wechat 主文件拆出的模块：registerChatTools
 *
 * 纯搬移，未改逻辑。
 */


import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { listLiveAgents, readSessionTitle } from "../../session-info.js";
import { createUserMessage } from "@deepseek-ai/dsh-llm";


export * from "../types.js";
export * from "../../chatbot/memory.js";
export * from "../../chatbot/config.js";
import { loadChatbotConfig, userLabel } from "../../chatbot/config.js";
export * from "../../chatbot/contacts.js";
export * from "../../chatbot/prompt.js";
export * from "../../chatbot/image-search.js";
export * from "../../chatbot/agent.js";
export * from "../../chatbot/bot.js";
import type { ChatToolDeps, ContactEntry } from "../types.js";
import { activeBotEntry } from "../../chatbot/bot.js";
import { normalizeContacts, resolveSessionTarget, findContact } from "../../chatbot/contacts.js";
import { isWechatTurn, resolveChatAgentOptions } from "../../chatbot/agent.js";

import type { ToolRegisterApi } from "./tool-ctx.js";

export function registerChatSend(tools: ToolRegisterApi, deps: ChatToolDeps, agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "chat_send",
      description:
        `给${userLabel()}发一条微信消息。**聊天要分成多条短消息**：想说的分几次调用本工具，每次一两句，` +
        `不要把所有内容憋成一条长文。你每次调用，${userLabel()}手机上就是一条独立的消息。`,
      parameters: {
        text: { type: "string", required: true, description: "这一条要发的话（短，口语化）" },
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
      async execute(args: { text: string }): Promise<{ sent: true } | { sent: false; error: string }> {
        // 渠道门禁：只有「本轮由微信消息触发」才允许往微信发。
        // Web UI 里聊天时不打标记，这里直接拒绝 —— 不让 bot 自己判断要不要发。
        if (!isWechatTurn(agent)) {
          return { sent: false, error: "本轮不是微信消息触发的，不往微信发（请在当前对话里直接回复）" };
        }
        const text = String(args.text ?? "").trim();
        if (!text) return { sent: false, error: "空消息，不发送" };
        const result = await deps.sendText(text);
        return result.ok ? { sent: true } : { sent: false, error: result.error ?? "发送失败" };
      },
      presentCall: (args: { text: string }) => ({ card: "generic", title: "WeChat chat_send", kind: "other", rawInput: args.text }),
    })
  )
}

interface ScheduleEntryLike {
  id?: unknown;
  title?: unknown;
  prompt?: unknown;
  status?: unknown;
  scheduledAt?: unknown;
  target?: { sessionId?: unknown } | null;
}

interface ScheduleLike {
  create: (request: Record<string, unknown>, actorSessionId?: unknown) => Promise<ScheduleEntryLike>;
  list: (request?: Record<string, unknown>) => Promise<{ items?: ScheduleEntryLike[] } | ScheduleEntryLike[]>;
  edit: (request: Record<string, unknown>, actorSessionId?: unknown) => Promise<Record<string, unknown>>;
}

export function registerRemind(tools: ToolRegisterApi, deps: ChatToolDeps, agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "remind",
      description:
        `给自己设置/查看/取消定时任务。到点时 DSH 会唤醒你，你就能主动给${userLabel()}发消息——` +
        "比如「每天早上 7 点叫他起床」「2 小时后提醒他喝水」「2027-01-16 08:30 提醒他抢票」。四选一：" +
        "at（指定具体时间，ISO 8601 带时区）、after_minutes（多少分钟后一次）、every_hours（每隔几小时）、daily_at（每天 HH:mm）。",
      parameters: {
        action: {
          type: "string",
          enum: ["create", "list", "delete"],
          description: "create 新建 / list 查看 / delete 取消",
        },
        text: { type: "string", description: "create 必填：到点时要做的事（会作为唤醒你的提示）" },
        at: { type: "string", description: "一次性：具体时间，ISO 8601 带时区，如 2027-01-16T08:30:00+08:00" },
        after_minutes: { type: "number", description: "一次性：多少分钟之后" },
        every_hours: { type: "number", description: "周期：每隔多少小时" },
        daily_at: { type: "string", description: "每天几点，格式 HH:mm，按本地时区" },
        id: { type: "string", description: "delete 必填：任务 id" },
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
      async execute(args: {
        action?: string;
        text?: string;
        at?: string;
        after_minutes?: number;
        every_hours?: number;
        daily_at?: string;
        id?: string;
      }) {
        const config = loadChatbotConfig();
        const bot = activeBotEntry(config);
        if (!bot) return { ok: false, detail: "还没有聊天人格" };
        const agentCtx = (agent as unknown as { ctx: { get?: (name: string) => unknown } }).ctx;
        const schedule = (deps.hostCtx?.get?.("schedule") ?? agentCtx.get?.("schedule")) as ScheduleLike | undefined;
        if (!schedule) return { ok: false, detail: "定时服务不可用（该会话没挂 schedule）" };
        const sid = bot.sessionId as unknown;
        const action = String(args.action ?? "create").toLowerCase();

        try {
          if (action === "list") {
            const page = await schedule.list({ limit: 200 });
            const items: ScheduleEntryLike[] = Array.isArray(page) ? page : Array.isArray(page?.items) ? page.items : [];
            const mine = items.filter((it) => String(it?.target?.sessionId ?? "") === String(sid));
            if (mine.length === 0) return { ok: true, detail: "现在没有任何定时任务" };
            const lines = mine.map(
              (it) =>
                `- ${String(it.id ?? "")}：${String(it.title ?? "")}（${String(it.prompt ?? "")}）` +
                `${it.status ? ` [${String(it.status)}]` : ""}` +
                `${typeof it.scheduledAt === "string" ? `，下次 ${it.scheduledAt}` : ""}`
            );
            return { ok: true, detail: lines.join("\n") };
          }

          if (action === "delete") {
            const id = String(args.id ?? "").trim();
            if (!id) return { ok: false, detail: "缺 id，先用 action=list 看看有哪些" };
            const result = await schedule.edit({ id, action: "delete" });
            if (result && result.code === "schedule_not_found") return { ok: false, detail: `没有找到定时任务 ${id}` };
            return { ok: true, detail: `已取消 ${id}` };
          }

          const text = String(args.text ?? "").trim();
          if (!text) return { ok: false, detail: "create 需要 text（到点要做的事）" };
          let timing: Record<string, unknown>;
          const at = typeof args.at === "string" ? args.at.trim() : "";
          if (at !== "") {
            if (Number.isNaN(Date.parse(at))) {
              return { ok: false, detail: "at 要写带时区的 ISO 时间，比如 2027-01-16T08:30:00+08:00" };
            }
            timing = { kind: "at", at };
          } else if (typeof args.after_minutes === "number" && args.after_minutes > 0) {
            timing = { kind: "after", after_seconds: Math.round(args.after_minutes * 60) };
          } else if (typeof args.every_hours === "number" && args.every_hours > 0) {
            timing = { kind: "every", every_seconds: Math.round(args.every_hours * 3600) };
          } else if (typeof args.daily_at === "string" && /^\d{1,2}:\d{2}$/.test(args.daily_at.trim())) {
            const [hour, minute] = args.daily_at.trim().split(":").map((v) => Number(v));
            const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
            timing = {
              kind: "daily",
              daily: { time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`, time_zone: timeZone },
            };
          } else {
            return { ok: false, detail: "要指定 at / after_minutes / every_hours / daily_at 其中一个" };
          }
          const record = await schedule.create(
            { title: text.slice(0, 120), prompt: text, timing, target: { kind: "session", sessionId: sid } },
            sid
          );
          return { ok: true, detail: `已设置定时任务 ${String(record?.id ?? "")}：${text}` };
        } catch (err) {
          return { ok: false, detail: `定时任务操作失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
      presentCall: () => ({ card: "generic", title: "Schedule reminder", kind: "other" }),
    })
  )
}

export function registerNotifySession(tools: ToolRegisterApi, deps: ChatToolDeps, agent: Agent): () => void {
  return tools.register(
    defineTool({
      name: "notify_session",
      description:
        "给其他会话发一条消息，让对方去做事。" +
        `${userLabel()}说「找某某」「让某人看看」时就用它：target 直接写对方的名字即可。` +
        "**对方不在线也没关系——会自动唤醒对方**。" +
        "只能发、读不到对方回复；对方想找你时会主动发消息给你。" +
        "不确定有哪些人在线就先 action=list。",
      parameters: {
        action: { type: "string", enum: ["list", "send"], description: "list 列出可发会话 / send 发送" },
        target: { type: "string", description: "send 必填：会话序号（1/2/3…）或会话名关键字" },
        text: { type: "string", description: "send 必填：要传达的话" },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { ok: { type: "boolean", required: true }, detail: { type: "string", required: true } },
        },
        render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args: { action?: string; target?: string; text?: string }) {
        const config = loadChatbotConfig();
        const bot = activeBotEntry(config);
        // 优先用插件自己的 host ctx：agent.ctx 没声明 sessionTitle 的 inject，属性访问会直接抛
        const hostCtx = (deps.hostCtx as unknown as Context | undefined) ?? (agent as unknown as { ctx: Context }).ctx;
        const roots = listLiveAgents(hostCtx);
        if (String(args.action ?? "list").toLowerCase() === "list") {
          const lines = roots.map((a, i) => `  ${i + 1}. ${readSessionTitle(hostCtx, a) ?? "(未命名)"}`);
          // 通讯录里记了 sessionId、但当前不在内存的人：发消息会自动唤醒
          const contacts = normalizeContacts(loadChatbotConfig().contacts as Record<string, unknown> | undefined);
          const liveIds = new Set(roots.map((a) => String(a.id)));
          const offline = Object.entries(contacts)
            .filter(([, entry]) => entry.sessionId && !liveIds.has(entry.sessionId))
            .map(([alias]) => alias);
          const head = lines.length ? lines.join("\n") : "  （当前没有在线会话）";
          const tail = offline.length
            ? `\n\n以下同事当前离线（发消息会自动唤醒）：\n  ${offline.join("、")}`
            : "";
          return { ok: true, detail: head + tail };
        }
        const targetText = String(args.target ?? "").trim();
        const text = String(args.text ?? "").trim();
        if (!targetText || !text) return { ok: false, detail: "send 需要 target 和 text" };
        const resolved = resolveSessionTarget(
          roots,
          targetText,
          (a) => readSessionTitle(hostCtx, a) ?? "",
          loadChatbotConfig().contacts as Record<string, ContactEntry> | undefined
        );
        let picked = resolved.agent;
        let wakeNote = "";

        // live 里没有：按通讯录的 sessionId 唤醒）
        if (!picked) {
          const contacts = normalizeContacts(loadChatbotConfig().contacts as Record<string, unknown> | undefined);
          const contact = findContact(contacts, targetText);
          const sid = contact?.entry.sessionId ?? (/^session-[0-9a-z-]{6,}$/i.test(targetText) ? targetText : undefined);
          if (sid) {
            const agentRegistry = (hostCtx as unknown as {
              agents: {
                get: (id: unknown) => Agent | undefined;
                resume?: (options: { resumeSessionId: string; agentOptions?: Record<string, unknown> }) => Promise<{ agent: Agent }>;
              };
            }).agents;
            picked = agentRegistry.get(sid);
            if (!picked && typeof agentRegistry.resume === "function") {
              try {
                picked = (
                  await agentRegistry.resume({
                    resumeSessionId: sid,
                    agentOptions: resolveChatAgentOptions(hostCtx as Context, loadChatbotConfig()) as Record<string, unknown>,
                  })
                ).agent;
                wakeNote = "（对方原本离线，已唤醒）";
              } catch (err) {
                return {
                  ok: false,
                  detail: `「${contact?.alias ?? targetText}」的会话（${sid}）唤醒失败：${err instanceof Error ? err.message : String(err)}`,
                };
              }
            }
          }
        }

        if (!picked) {
          const list = resolved.candidates.map((c, i) => `  ${i + 1}. ${c.title}`).join("\n");
          return {
            ok: false,
            detail: `没找到「${targetText}」。当前能发的会话：\n${list}\n（可以用序号、标题里的字，或直接给 session-id）`,
          };
        }
        const from = bot ? `【来自 ${bot.name}（聊天人格）】` : "【来自聊天人格】";
        picked.followup(
          createUserMessage({
            content: [{ type: "text", text: `${from}${text}` }],
            source: { kind: "plugin:gateway" } as unknown as Parameters<typeof createUserMessage>[0]["source"],
          })
        );
        const finalTitle = readSessionTitle(hostCtx, picked) ?? String(picked.id);
        return { ok: true, detail: `已发给 ${finalTitle}${wakeNote}` };
      },
      presentCall: () => ({ card: "generic", title: "Notify session", kind: "other" }),
    })
  )
}
