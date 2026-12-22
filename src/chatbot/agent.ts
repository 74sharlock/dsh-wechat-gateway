/**
 * 从 chatbot/wechat 主文件拆出的模块：resolveChatAgentOptions, deliverToActiveBot
 *
 * 纯搬移，未改逻辑。
 */


import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";

import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { setSessionTitle } from "./bot.js";

export * from "./types.js";
export * from "../chatbot/memory.js";
export * from "../chatbot/config.js";
import { loadChatbotConfig, runtimeDefaults, userLabel } from "../chatbot/config.js";
export * from "../chatbot/contacts.js";
export * from "../chatbot/prompt.js";
export * from "../chatbot/image-search.js";
import type { ChatbotConfig, ChatInboundImage } from "./types.js";
import { activeBotEntry } from "./bot.js";
import { buildChatPromptPrefix } from "./prompt.js";
import { ensureChatTools } from "./tools.js";
import { currentChatToolBridge, stripWechatSend } from "../tool-registry.js";

/**
 * 解析聊天会话要用的 agentOptions。
 *
 * 为什么必须有：会话创建时拿不到 provider/model，系统提示词里的 {{model}} 变量
 * 就没有值，整轮直接报 `prompt variable "{{model}}" has no value
 * (section "deployment:persona-prefix")`，用户看到的就是「bot 一个字不回」。
 *
 * 取值顺序：插件配置 → 宿主默认模型 → 当前活跃会话的模型。
 * 三条都拿不到时由调用方报错，不要建出一个注定跑不起来的会话。
 */
/**
 * 「本轮能不能往微信发」的标记。
 *
 * 两种来源允许：
 *   - 微信消息触发的回合（deliverToActiveBot 时打点）
 *   - 定时任务投递到会话的回合（消息 source.kind === "schedule"，领取消息时打点）
 * 其它来源（比如用户在 Web UI 里直接跟这个会话说话）一律拒绝发送。
 * 用 WeakSet 是为了不长期持有 agent 对象。
 */
const wechatTurns = new WeakSet<object>();
const scheduleTurns = new WeakSet<object>();

export function markWechatTurn(agent: object): void {
  wechatTurns.add(agent);
}

export function clearWechatTurn(agent: object): void {
  wechatTurns.delete(agent);
}

/** 定时提醒触发的回合也允许往微信发；非 schedule 来源领取消息时收回。 */
export function markScheduleTurn(agent: object, on: boolean): void {
  if (on) scheduleTurns.add(agent);
  else scheduleTurns.delete(agent);
}

export function isWechatTurn(agent: object | undefined): boolean {
  return agent ? wechatTurns.has(agent) || scheduleTurns.has(agent) : false;
}

export function resolveChatAgentOptions(
  ctx: Context,
  config: ChatbotConfig
): { provider?: string; model?: string; reasoningEffort?: string } {
  const out: { provider?: string; model?: string; reasoningEffort?: string } = {};
  const service = (ctx as unknown as { get?: (name: string) => unknown }).get;
  // 空串不能当「有值」：插件配置没填时上游传下来的是 ""，用 ?? 会把它当成有效值，
  // 结果就是拿不到模型、会话建出来每轮报 {{model}} 没值。
  const firstFilled = (...values: Array<string | undefined>): string | undefined => {
    for (const value of values) {
      const text = typeof value === "string" ? value.trim() : "";
      if (text.length > 0) return text;
    }
    return undefined;
  };
  // 宿主默认模型：全新安装、还没有任何活跃会话时，它是唯一能拿到模型的来源
  let defaults: { provider?: string; model?: string; reasoningEffort?: string } = {};
  try {
    const dm = service?.("agentDefaultModel") as
      | { currentSelection?: () => { provider?: string; model?: string; reasoningEffort?: string } }
      | undefined;
    defaults = dm?.currentSelection?.() ?? {};
  } catch {
    defaults = {};
  }
  // 兜底：当前活跃会话用的模型（用户可能在 GUI 里换过，比静态默认值更贴近现状）
  let sample: { provider?: string; model?: string } | undefined;
  try {
    const agents = (ctx as unknown as {
      agents?: {
        roots?: () => Array<{ options?: { provider?: string; model?: string } }>;
        list?: () => Array<{ options?: { provider?: string; model?: string } }>;
      };
    }).agents;
    const roots = agents?.roots?.() ?? [];
    sample = (roots[0] ?? agents?.list?.()?.[0])?.options;
  } catch {
    sample = undefined;
  }
  const provider = firstFilled(config.provider, runtimeDefaults.provider, defaults.provider, sample?.provider);
  const model = firstFilled(config.model, runtimeDefaults.model, defaults.model, sample?.model);
  if (provider) out.provider = provider;
  if (model) out.model = model;
  // 推理等级默认 low（聊天够用、比 off 稳），想更强就写 high/max，想省就写 off。
  out.reasoningEffort =
    firstFilled(config.reasoningEffort, runtimeDefaults.reasoningEffort) ?? "low";
  return out;
}

/**
 * 取 bot 的 agent 实例；offline（会话在盘上、进程里没有实例）时先 resume 把它叫醒。
 *
 * 会话存在不代表 agent 存在：只有被 create/resume 过才有内存实例。工具清单、投递
 * 都要靠这个实例，所以两处入口共用同一段逻辑，避免「这里叫醒那里没叫醒」。
 *
 * @returns bot 还没建、或 resume 失败时返回 undefined
 */
export async function ensureBotAgent(ctx: Context): Promise<Agent | undefined> {
  const config = loadChatbotConfig();
  const bot = activeBotEntry(config);
  if (!bot) return undefined;
  const agents = (ctx as unknown as {
    agents: {
      get: (id: unknown) => Agent | undefined;
      resume?: (options: { resumeSessionId: string; agentOptions?: Record<string, unknown> }) => Promise<{ agent: Agent }>;
    };
  }).agents;
  let agent = agents.get(bot.sessionId);
  if (!agent && typeof agents.resume === "function") {
    try {
      agent = (
        await agents.resume({
          resumeSessionId: bot.sessionId,
          agentOptions: resolveChatAgentOptions(ctx, config) as Record<string, unknown>,
        })
      ).agent;
    } catch {
      // 恢复失败就交给调用方按「拿不到」处理
    }
  }
  return agent;
}

/**
 * 把入站图片交给宿主 attachments 服务升成可注入的图片块（浏览器粘贴图片走的就是这条路）。
 * 失败时退化成说明文字，不吞掉这条消息。
 */
export async function admitInboundImages(
  ctx: Context,
  images: ChatInboundImage[]
): Promise<{ parts: unknown[]; delivered: number }> {
  const parts: unknown[] = [];
  if (images.length === 0) return { parts, delivered: 0 };
  const store = (ctx as unknown as {
    get?: (name: string) => unknown;
    attachments?: unknown;
  }).get?.("attachments") ?? (ctx as unknown as { attachments?: unknown }).attachments;
  const admit = (store as { admitPromptContent?: (parts: unknown[]) => Promise<unknown[]> } | undefined)
    ?.admitPromptContent;
  if (typeof admit !== "function") {
    parts.push({
      type: "text",
      text: `（${userLabel()}发来 ${images.length} 张图，但 attachments 服务不可用，你暂时看不到图；文件在：${images.map((i) => i.localPath ?? i.name ?? "?").join(", ")}）`,
    });
    return { parts, delivered: 0 };
  }
  try {
    const admitted = await admit.call(
      store,
      images.map((img) => ({ type: "image", mediaType: img.mediaType, data: img.data, name: img.name }))
    );
    for (const part of admitted ?? []) parts.push(part);
    return { parts, delivered: (admitted ?? []).length };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[gateway] 图片注入失败：${reason}`);
    parts.push({ type: "text", text: `（${userLabel()}发来 ${images.length} 张图，但图片注入失败：${reason}）` });
    return { parts, delivered: 0 };
  }
}

export async function deliverToActiveBot(
  ctx: Context,
  text: string,
  images: ChatInboundImage[] = [],
  opts: { steer?: boolean } = {}
): Promise<{ ok: boolean; agent?: Agent; error?: string; imagesDelivered?: number }> {
  const config = loadChatbotConfig();
  const bot = activeBotEntry(config);
  if (!bot) return { ok: false, error: "还没创建聊天机器人，先发 @createBot 你叫XXX，你是……" };
  const agent = await ensureBotAgent(ctx);
  if (!agent) {
    return { ok: false, error: `人格「${bot.name}」的会话不在运行（${bot.sessionId}），也恢复不了` };
  }
  // 每轮顺手校正一次会话标题（幂等，已是目标名字会短路）
  setSessionTitle(ctx, agent, bot.name);

  // 每轮投递前自检一次工具：插件热重载会把注册的工具全摘掉，不自检就得重启实例；
  // 同时摘掉 wechat_send——bot 会话只留 chat_send，免得模型在两个功能重叠的工具里选错。
  const bridge = currentChatToolBridge();
  if (bridge) {
    ensureChatTools(agent, { sendText: bridge.sendText, sendImage: bridge.sendImage, hostCtx: ctx });
  }
  stripWechatSend(String(bot.sessionId));

  const prefix = buildChatPromptPrefix(config);
  const heading = prefix ? `${prefix}\n\n【${userLabel()}说】\n${text || "（发来一张图片）"}` : text || "（发来一张图片）";
  const content: unknown[] = [{ type: "text", text: heading }];

  // 图片进上下文：把字节交给 DSH 的 attachments 服务升成引用（浏览器粘贴图片走的就是这条路）
  let imagesDelivered = 0;
  if (images.length > 0) {
    const admitted = await admitInboundImages(ctx, images);
    content.push(...admitted.parts);
    imagesDelivered = admitted.delivered;
  }

  const message = createUserMessage({
    content: content as Parameters<typeof createUserMessage>[0]["content"],
    source: { kind: "plugin:gateway" } as unknown as Parameters<typeof createUserMessage>[0]["source"],
  });
  // steer = 打断当前回合、立刻处理这条（优先回应用户最新的话）；
  // followup = 排队等当前回合跑完，消息一多就滞后、回复对不上话。
  // 这一轮是微信来的：放行 chat_send / send_image，直到调用方清掉标记
  markWechatTurn(agent);
  const steerable = agent as unknown as { steer?: (msg: unknown) => void };
  if (opts.steer === true && typeof steerable.steer === "function") {
    steerable.steer(message);
  } else {
    agent.followup(message);
  }
  return { ok: true, agent, imagesDelivered };
}
