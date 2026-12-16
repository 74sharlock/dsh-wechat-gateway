/**
 * 多行收集：把连着发的多条消息攒成一条，再一次投给会话或 bot。
 *
 * 微信一条消息只能装一种内容（文字 / 图片 / 语音），没法图文混排；
 * 进收集后，后续消息都先存起来，@send 时拼成一条发出去，@cancel 丢弃。
 */
import type { WeixinMessage } from "./protocol.js";
import { SessionId } from "@deepseek-ai/dsh-session";

import {
  activeBotEntry,
  CHATBOT_NOT_READY_HINT,
  chatModelAcceptsImages,
  isChatBotReady,
  loadChatbotConfig,
  type ChatInboundImage,
} from "../chatbot.js";
import type { WechatBridge } from "./bridge.js";
import { transcribeInboundVoice } from "./chat-flow.js";
import { deliverCollectToBot } from "./collect-bot.js";
import { collectInboundImages } from "./inbound-images.js";
import { inject } from "./inject.js";
import { sendQueuedText } from "./outbound.js";
import { extractInboundImages, extractInboundVoice, extractText } from "./protocol.js";

/** 每分钟提醒一次。 */
const REMINDER_MS = 60_000;
/** 5 分钟没有新消息自动取消。 */
const IDLE_CANCEL_MS = 5 * 60_000;

export type CollectTarget =
  | { kind: "session"; sessionId: string; alias: string }
  | { kind: "bot" };

export interface CollectDraft {
  target: CollectTarget;
  texts: string[];
  images: ChatInboundImage[];
  /** 收到的消息条数（文字/图/语音各算一条） */
  count: number;
  replyTo: string;
  contextToken?: string;
  reminderTimer: ReturnType<typeof setInterval> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

function targetLabel(target: CollectTarget): string {
  return target.kind === "session" ? `会话 @${target.alias}` : "聊天 bot";
}

function stopTimers(draft: CollectDraft): void {
  if (draft.reminderTimer) clearInterval(draft.reminderTimer);
  if (draft.idleTimer) clearTimeout(draft.idleTimer);
  draft.reminderTimer = null;
  draft.idleTimer = null;
}

/** 5 分钟没新消息自动取消；每来一条消息重计时。 */
function armIdleTimer(this: WechatBridge, draft: CollectDraft): void {
  if (draft.idleTimer) clearTimeout(draft.idleTimer);
  draft.idleTimer = setTimeout(() => {
    if (this.collect !== draft) return;
    stopTimers(draft);
    this.collect = null;
    void sendQueuedText
      .call(this, draft.replyTo, `⏱ 5 分钟没有新消息，收集已自动取消（${draft.count} 条内容没发出去）。`, draft.contextToken)
      .catch(() => undefined);
  }, IDLE_CANCEL_MS);
}

/** 开始收集；已经在收时只提示，不切换目标。 */
export async function openCollect(
  this: WechatBridge,
  target: CollectTarget,
  replyTo: string,
  contextToken?: string
): Promise<void> {
  if (this.collect) {
    const d = this.collect;
    await sendQueuedText.call(
      this,
      replyTo,
      `正在给${targetLabel(d.target)}收集（已 ${d.count} 条）。\n发 @send 提交，@cancel 取消。`,
      contextToken
    );
    return;
  }
  const draft: CollectDraft = {
    target,
    texts: [],
    images: [],
    count: 0,
    replyTo,
    contextToken,
    reminderTimer: null,
    idleTimer: null,
  };
  this.collect = draft;
  draft.reminderTimer = setInterval(() => {
    if (this.collect !== draft) return;
    void sendQueuedText
      .call(
        this,
        replyTo,
        `📥 还在收集给${targetLabel(draft.target)}的内容（已 ${draft.count} 条）。\n发 @send 提交，@cancel 取消；5 分钟没有新消息会自动取消。`,
        contextToken
      )
      .catch(() => undefined);
  }, REMINDER_MS);
  armIdleTimer.call(this, draft);
  await sendQueuedText.call(
    this,
    replyTo,
    `📥 开始收集（目标：${targetLabel(target)}）。\n之后发的文字、图片、语音都会先存着，不会马上发出去。\n全部发完发 @send 一次提交；@cancel 取消。\n每分钟提醒一次，5 分钟没有新消息会自动取消。`,
    contextToken
  );
}

/** 把一条消息收进草稿（文字、语音转写、图片）。 */
export async function appendToCollect(
  this: WechatBridge,
  msg: WeixinMessage
): Promise<void> {
  const draft = this.collect;
  if (!draft) return;
  const text = extractText(msg).trim();
  let spoken = "";
  if (extractInboundVoice(msg).length > 0) {
    spoken = (await transcribeInboundVoice.call(this, msg)).trim();
  }
  const images =
    extractInboundImages(msg).length > 0
      ? await collectInboundImages.call(this, msg, { workDir: loadChatbotConfig().workDir })
      : [];
  if (text) draft.texts.push(text);
  if (spoken) draft.texts.push(spoken);
  if (images.length > 0) draft.images.push(...images);
  draft.count += 1;
  armIdleTimer.call(this, draft);
}

/** @send：把草稿拼成一条发出去。 */
export async function sendCollect(this: WechatBridge, replyTo: string, contextToken?: string): Promise<void> {
  const draft = this.collect;
  if (!draft) {
    await sendQueuedText.call(this, replyTo, "现在没有在收集。发 @N /collect 或 /collect 开始。", contextToken);
    return;
  }
  if (draft.count === 0 || (draft.texts.length === 0 && draft.images.length === 0)) {
    await sendQueuedText.call(this, replyTo, "收集里还没有内容，继续发，或发 @cancel 取消。", contextToken);
    return;
  }
  stopTimers(draft);
  this.collect = null;
  const text = draft.texts.join("\n\n").trim();
  const count = draft.count;

  if (draft.target.kind === "session") {
    let images = draft.images;
    const agent = this.ctx.agents.get(SessionId(draft.target.sessionId));
    if (agent && images.length > 0) {
      const opts = (agent as unknown as { options?: { provider?: string; model?: string } }).options;
      const cap = await chatModelAcceptsImages(this.ctx, { provider: opts?.provider, model: opts?.model });
      if (cap === false) {
        images = [];
        await sendQueuedText.call(this, replyTo, "当前会话模型只接收文字，图片没发；文字照常发。", contextToken);
      }
    }
    await inject.call(this, draft.target.sessionId, `（多行收集 ${count} 条）`, text, replyTo, contextToken, images);
    return;
  }

  // bot：等待回复放后台，别卡住轮询主循环
  void deliverCollectToBot.call(this, text, draft.images, replyTo, contextToken).catch((err) => {
    this.logWarn("收集内容投递给 bot 失败", err);
  });
}

/** @cancel：丢弃草稿。 */
export async function cancelCollect(this: WechatBridge, replyTo: string, contextToken?: string): Promise<void> {
  const draft = this.collect;
  if (!draft) {
    await sendQueuedText.call(this, replyTo, "现在没有在收集。", contextToken);
    return;
  }
  stopTimers(draft);
  this.collect = null;
  await sendQueuedText.call(this, replyTo, `已取消收集（${draft.count} 条内容没有发出）。`, contextToken);
}

/**
 * 入站消息的收集入口：返回 true 表示这条已被收集逻辑吃掉，不用再走别的路由。
 * 收集进行中时，除 @send / @cancel 之外全部进草稿（包括 @ls 这类命令）。
 */
export async function routeCollectCommand(
  this: WechatBridge,
  trimmed: string,
  msg: WeixinMessage,
  from: string
): Promise<boolean> {
  if (this.collect) {
    if (/^(?:@send|\/s)$/i.test(trimmed)) {
      this.log("matched send");
      await sendCollect.call(this, from, msg.context_token);
      return true;
    }
    if (/^(?:@cancel|\/x)$/i.test(trimmed)) {
      this.log("matched cancel");
      await cancelCollect.call(this, from, msg.context_token);
      return true;
    }
    await appendToCollect.call(this, msg);
    return true;
  }
  if (/^(?:@send|@cancel|\/s|\/x)$/i.test(trimmed)) {
    await sendQueuedText.call(this, from, "现在没有在收集。发 @N /c 或 /c 开始。", msg.context_token);
    return true;
  }
  if (/^(?:\/collect|\/c)$/i.test(trimmed)) {
    this.log("matched /collect (bot)");
    const chatConfig = loadChatbotConfig();
    if (!isChatBotReady(chatConfig)) {
      await sendQueuedText.call(this, from, CHATBOT_NOT_READY_HINT, msg.context_token);
      return true;
    }
    if (!activeBotEntry(chatConfig)) {
      await sendQueuedText.call(
        this,
        from,
        "还没建人格。发一条：@createBot 你叫XX，你是…… 我建好之后直接说话就行。",
        msg.context_token
      );
      return true;
    }
    await openCollect.call(this, { kind: "bot" }, from, msg.context_token);
    return true;
  }
  return false;
}
