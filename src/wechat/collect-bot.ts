/**
 * 多行收集的 bot 投递：把拼好的一条内容当成普通聊天发给 bot，等回复并回传。
 */
import { SessionId } from "@deepseek-ai/dsh-session";

import {
  activeBotEntry,
  CHATBOT_NOT_READY_HINT,
  chatModelAcceptsImages,
  clearWechatTurn,
  deliverToActiveBot,
  ensureBotAgent,
  isChatBotReady,
  loadChatbotConfig,
  type ChatInboundImage,
} from "../chatbot.js";
import type { WechatBridge } from "./bridge.js";
import { countChatSendsSince, lastTurnError } from "./chat-flow.js";
import { waitForResult } from "./inject.js";
import { sendQueuedText, sendTextChunked } from "./outbound.js";

/** 把收集内容当成一条普通聊天投给 bot。 */
export async function deliverCollectToBot(
  this: WechatBridge,
  text: string,
  images: ChatInboundImage[],
  replyTo: string,
  contextToken?: string
): Promise<void> {
  const chatConfig = loadChatbotConfig();
  if (!isChatBotReady(chatConfig)) {
    await sendQueuedText.call(this, replyTo, CHATBOT_NOT_READY_HINT, contextToken);
    return;
  }
  const bot = activeBotEntry(chatConfig);
  if (!bot) {
    await sendQueuedText.call(
      this,
      replyTo,
      "还没建人格。发一条：@createBot 你叫XX，你是…… 我建好之后直接说话就行。",
      contextToken
    );
    return;
  }
  const liveAgent = this.ctx.agents.get(SessionId(bot.sessionId)) ?? (await ensureBotAgent(this.ctx));
  const startSeq = liveAgent ? this.sessionEvents(liveAgent).length : 0;

  let imgs = images;
  if (imgs.length > 0) {
    const agentOptions = (liveAgent as unknown as { options?: { provider?: string; model?: string } } | undefined)
      ?.options;
    const capability = await chatModelAcceptsImages(this.ctx, {
      provider: agentOptions?.provider ?? chatConfig.provider,
      model: agentOptions?.model ?? chatConfig.model,
    });
    if (capability === false) {
      imgs = [];
      await sendQueuedText.call(
        this,
        replyTo,
        "当前模型只接收文字，看不到你发的图片。换一个支持读图的模型再发，或者直接用文字描述。",
        contextToken
      );
    }
  }

  const delivered = await deliverToActiveBot(this.ctx, text, imgs, { steer: true });
  if (!delivered.ok || !delivered.agent) {
    await sendQueuedText.call(this, replyTo, delivered.error ?? "投递失败", contextToken);
    return;
  }
  const agent = delivered.agent;
  const reply = await waitForResult.call(this, agent, startSeq);
  clearWechatTurn(agent);
  if (countChatSendsSince.call(this, agent, startSeq) > 0) return;
  if (reply.trim()) {
    await sendTextChunked.call(this, replyTo, reply, contextToken);
    return;
  }
  const turnError = lastTurnError.call(this, agent, startSeq);
  if (turnError) {
    await sendQueuedText.call(this, replyTo, `bot 这一轮直接报错了（不是不说话）：\n${turnError.slice(0, 300)}`, contextToken);
    return;
  }
  await sendQueuedText.call(this, replyTo, "（bot 这条没说话，可能出岔子了，再说一次试试）", contextToken);
}
