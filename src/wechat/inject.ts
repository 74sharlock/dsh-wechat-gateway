




import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";


import { defaultAgent, readSessionTitle } from "../session-info.js";
import { admitInboundImages, type ChatInboundImage } from "../chatbot.js";

import type { WechatBridge } from "./bridge.js";
import { sendQueuedText } from "./outbound.js";
import { sleep } from "./lifecycle.js";
import { lastAssistantReplySince } from "./agent-commands.js";

/**
 * Wait for the agent to finish processing the injected message, then return
 * the new assistant messages appended after `startSeq`.
 */
export async function waitForResult(this: WechatBridge,
  agent: Agent,
  startSeq: number,
  timeoutMs = 10 * 60 * 1000,
): Promise<string> {
  try {
    await Promise.race([
      agent.whenIdle(),
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("timeout")), timeoutMs),
      ),
    ]);
  } catch {
    this.logWarn(`waitForResult: agent not idle within ${timeoutMs}ms`);
  }
  // Collect new assistant/message events appended after startSeq.
  const events = this.sessionEvents(agent);
  const texts: string[] = [];
  for (let i = startSeq; i < events.length; i++) {
    const ev = events[i] as { type?: string; data?: { message?: { content?: unknown[] } } };
    if (ev.type === "assistant/message" && ev.data?.message?.content) {
      const t = this.extractAssistantText(ev.data.message.content);
      if (t) texts.push(t);
    }
  }
  return texts.join("\n\n").trim();
}

/** Inject a task into a DSH agent session, then notify via WeChat. */
export async function inject(this: WechatBridge,
  sessionId: string | null,
  task: string,
  fullText: string,
  replyTo: string,
  contextToken?: string,
  images: ChatInboundImage[] = [],
): Promise<void> {
  let agent: Agent | undefined;

  if (sessionId) {
    agent = this.ctx.agents.get(SessionId(sessionId));
    if (!agent) {
      await sendQueuedText.call(this, 
        replyTo,
        `会话不存在或已结束。\n\n发 @ls 查看可用会话。`,
        contextToken,
      );
      return;
    }
  } else {
    const pick = defaultAgent(this.ctx);
    if (!pick) {
      await sendQueuedText.call(this, replyTo, "当前没有活跃的 DSH 会话。", contextToken);
      return;
    }
    agent = pick;
  }

  const startSeq = this.sessionEvents(agent).length;
  const content: unknown[] = [{ type: "text", text: `[来自微信] ${fullText}` }];
  if (images.length > 0) {
    const admitted = await admitInboundImages(this.ctx, images);
    content.push(...admitted.parts);
  }
  const message = createUserMessage({
    content: content as Parameters<typeof createUserMessage>[0]["content"],
    // v4 拒 kind:'plugin'，"plugin:gateway" 在 v3/v4 均合法。
    // 断言绕过 0.1.x 的 kind 联合类型（运行时准入只看「非空字符串」）。
    source: { kind: "plugin:gateway" } as unknown as Parameters<
      typeof createUserMessage
    >[0]["source"],
  });

  agent.followup(message);
  this.log(`injected task (${task.length} chars)`);
  const title = readSessionTitle(this.ctx, agent) ?? "目标对话";
  await sendQueuedText.call(this, replyTo, `✅ 「${title}」已经收到消息，正在处理中…`, contextToken);

  // 收尾（等任务跑完 + 回传最后一条回复）放后台：不然轮询主循环会被这个
  // 会话占住最长十分钟，期间所有微信消息都收不到也回不了。
  // 按 agent 分链——不同会话互不阻塞，同一会话的多次注入仍按顺序收尾。
  const target = agent;
  this.runInBackground(target as unknown as object, async () => {
    this.log("waiting for agent to finish...");
    await waitForResult.call(this, target, startSeq);
    // 超时的那一刻回复可能刚好落地，给一点settle时间
    if (target.status !== "idle") {
      await sleep.call(this, 1500);
    }
    const lastReply = lastAssistantReplySince.call(this, target, startSeq);
    if (lastReply) {
      this.log(`task done, sending last reply to WeChat (${lastReply.length} chars)`);
      await sendQueuedText.call(this, replyTo, lastReply, contextToken);
    } else {
      await sendQueuedText.call(this, replyTo, `⚠️ 任务已完成（无文字回复）。`, contextToken);
    }
  });
}
