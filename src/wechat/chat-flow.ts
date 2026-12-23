
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Agent } from "@deepseek-ai/dsh-agent";

import { SessionId } from "@deepseek-ai/dsh-session";


import { downloadInboundImage } from "../weixin-inbound-media.js";
import { checkVoiceReadiness, looksLikeSilk, silkToWav, transcribeWav } from "../weixin-voice.js";
import { userLabel } from "../chatbot.js";
import { activeBotEntry, CHATBOT_NOT_READY_HINT, chatModelAcceptsImages, clearWechatTurn, ensureBotAgent, isChatBotReady, deliverToActiveBot, loadChatbotConfig } from "../chatbot.js";
import type { WechatBridge } from "./bridge.js";
import { sendQueuedText, sendTextChunked } from "./outbound.js";
import { waitForResult } from "./inject.js";
import { WeixinMessage, extractInboundImages, extractInboundVoice } from "./protocol.js";
import { collectInboundImages } from "./inbound-images.js";

export { collectInboundImages };

/**
 * 取「startSeq 之后最后一次 turn 失败的报错信息」。
 * 用于兜底：bot 一个字没发时，先把真实原因（如 prompt variable 缺失）
 * 报给用户，而不是含糊的「可能出岔子了」。
 */
/**
 * 处理一条「纯聊天」消息（在 chatQueue 里串行执行，不阻塞主轮询）。
 * 顺序：收集入站图片 → 投递 → 等 bot 空闲 → 判断 bot 自己发过没有 → 兜底回传。
 */
export async function handleChatQueued(this: WechatBridge, job: {
  from: string;
  text: string;
  msg: WeixinMessage;
  /** 同一窗口内被这条覆盖掉的补发消息条数 */
  dropped?: number;
  /** 带媒体（图/语音）的原始消息；与 msg 可能不同 */
  mediaMsg?: WeixinMessage;
}): Promise<void> {
  const chatConfig = loadChatbotConfig();
  const bot = activeBotEntry(chatConfig);
  if (!isChatBotReady(chatConfig)) {
    // 未就绪 = 没开启 bot 或没设工作目录（保存时已保证两者同时成立）
    this.log("chat bot not ready, replying with setup hint");
    await sendQueuedText.call(this, job.from, CHATBOT_NOT_READY_HINT, job.msg.context_token);
    return;
  }
  if (!bot) {
    // 已开启但还没有人格：引导建人格，别静默丢弃
    this.log("no active bot, replying with createBot hint");
    await sendQueuedText.call(
      this,
      job.from,
      "还没建人格。发一条：@createBot 你叫XX，你是…… 我建好之后直接说话就行。",
      job.msg.context_token,
    );
    return;
  }
  // 冷启动时 agent 还不在内存（会话在盘上）：先叫醒再取事件基线。
  // 不然 startSeq 会是 0，历史里所有 chat_send 都被算成这一轮发过，回复被吞。
  const liveAgent = this.ctx.agents.get(SessionId(bot.sessionId)) ?? (await ensureBotAgent(this.ctx));
  const startSeq = liveAgent ? this.sessionEvents(liveAgent).length : 0;

  // 媒体总是取带媒体那条原始消息（合并时可能来自更早的一条）
  const mediaSource = job.mediaMsg ?? job.msg;
  const imageItems = extractInboundImages(mediaSource).length;
  let inbound = imageItems > 0 ? await collectInboundImages.call(this, mediaSource, chatConfig) : [];

  /**
   * 这条消息里「没能交给模型的部分」。
   *
   * why 集中收集：图片看不到、图片下载失败、语音转不出文字，是同一类问题——
   * 媒体被丢弃。以前每处各写一段提示，结果要么重复刷屏、要么干脆不说；
   * 统一收集后只回一次，并且由「还有没有文字」决定继续还是结束。
   */
  const mediaIssues: string[] = [];

  if (imageItems > 0 && inbound.length === 0) {
    mediaIssues.push("图片没收到（下载失败）");
  }

  // 模型只接收文字时，平台会把图静默降级成占位文字、不报错，所以要自己先判能力。
  // 能力以**会话实际在用的模型**为准：界面可以给单个会话换模型（会话级覆盖），
  // 插件配置里的模型只是新建会话时的默认值。
  if (inbound.length > 0) {
    const agentOptions = (liveAgent as unknown as { options?: { provider?: string; model?: string } } | undefined)?.options;
    const capability = await chatModelAcceptsImages(this.ctx, {
      provider: agentOptions?.provider ?? chatConfig.provider,
      model: agentOptions?.model ?? chatConfig.model,
    });
    if (capability === false) {
      this.log("当前模型不支持图片输入，丢弃入站图片");
      mediaIssues.push("当前模型只接收文字，看不到你发的图片");
      inbound = [];
    }
  }

  // ── 语音：模型还没就绪时，由**网关**先说一句，别让用户干等 ──
  // 网关说一句就行）
  const hasVoice = extractInboundVoice(mediaSource).length > 0;
  let waitNoticeSent = false;
  const sendWaitNotice = async () => {
    if (waitNoticeSent) return;
    waitNoticeSent = true;
    await sendQueuedText.call(this, job.from, "🎧 正在等待接听，请稍等…", job.msg.context_token);
  };
  if (hasVoice) {
    // ⚠️ 只有「没有微信自带转写」时，才需要关心本地 ASR 模型是否就绪。
    // 之前漏了这个判断，导致明明有 voice_item.text 也照样提示「正在等待接听」
    // （
    const hasWechatText = extractInboundVoice(mediaSource).some((item) => {
      const t = item.voice_item?.text;
      return typeof t === "string" && t.trim().length > 0;
    });
    if (!hasWechatText) {
      const readiness = checkVoiceReadiness(
        (this.ctx as unknown as { get?: (name: string) => unknown }).get?.("speechToText")
      );
      if (readiness.available && !readiness.ready) {
        this.log(`语音没有微信转写，且本地模型未就绪（${readiness.phase ?? "loading"}），先回一句等待提示`);
        await sendWaitNotice();
      }
    }
  }

  // 语音：SILK → WAV → 宿主内置语音转写；转写结果当文本，并注明这是语音
  const spoken = await transcribeInboundVoice.call(this, mediaSource, {
    onLongWait: () => {
      // 兜底：万一状态误判 ready 但实际很慢，等超过 8 秒才补一句
      void sendWaitNotice();
    },
  });
  // 语音转写依赖微信自带接口，微信改策略时可能什么文字都不给。
  if (hasVoice && spoken.trim().length === 0) {
    this.log("语音转写结果为空");
    mediaIssues.push("微信语音接口没有返回文字");
  }
  const baseText = spoken
    ? `${spoken}${job.text.trim() ? `\n${job.text}` : ""}`
    : job.text;
  const hasText = baseText.trim().length > 0;

  // 媒体有丢失时统一在这里说一次，并且由「还有没有文字」决定继续还是结束：
  // 没有文字就到此为止（不白跑一轮对话让模型对着占位符瞎猜），有文字就继续处理。
  if (mediaIssues.length > 0) {
    const summary = mediaIssues.join("；");
    // 单场景沿用各自的完整说法（带「怎么办」的建议），多场景才合并成一句
    const onlyImageUnsupported = mediaIssues.length === 1 && mediaIssues[0].startsWith("当前模型只接收文字");
    if (!hasText) {
      this.log("媒体全部丢失且没有文字，丢弃该消息并告知用户");
      await sendQueuedText.call(
        this,
        job.from,
        onlyImageUnsupported
          ? "当前模型只接收文字，看不到你发的图片。换一个支持读图的模型再发，或者直接用文字描述。"
          : `${summary}，上条消息已经被舍弃。可以再发一次，或直接打字。`,
        job.msg.context_token,
      );
      return;
    }
    await sendQueuedText.call(this, job.from, `${summary}，下面的文字我照常处理。`, job.msg.context_token);
  }
  // 窗口内被覆盖的补发消息：明确告诉模型以最新一条为准，避免它去猜旧内容
  const finalText =
    (job.dropped ?? 0) > 0
      ? `【用户连续发了 ${(job.dropped ?? 0) + 1} 条，前面几条已被后面的覆盖，以最后这条为准】\n${baseText}`
      : baseText;
  // steer：打断当前回合并立刻处理这条（用户最新的话优先）
  const delivered = await deliverToActiveBot(this.ctx, finalText, inbound, { steer: true });
  if (!delivered.ok || !delivered.agent) {
    await sendQueuedText.call(this, job.from, delivered.error ?? "投递失败", job.msg.context_token);
    return;
  }

  const reply = await waitForResult.call(this, delivered.agent, startSeq);
  // 本轮结束：收回微信发送许可。之后（比如用户在 Web UI 里继续说）默认不许往微信发。
  clearWechatTurn(delivered.agent);
  // 用会话事件里真实的 chat_send 调用数判断，不依赖全局计数器（队列化后计数器会串）
  const sends = countChatSendsSince.call(this, delivered.agent, startSeq);
  if (sends > 0) return; // bot 自己发过了，不再重复回传

  if (reply.trim()) {
    this.log("chat bot 没调 chat_send，兜底回传最后回复");
    await sendTextChunked.call(this, job.from, reply, job.msg.context_token);
    return;
  }
  const turnError = lastTurnError.call(this, delivered.agent, startSeq);
  if (turnError) {
    this.logWarn("chat bot 本轮报错（详情见会话日志）");
    await sendQueuedText.call(this, 
      job.from,
      `bot 这一轮直接报错了（不是不说话）：\n${turnError.slice(0, 300)}`,
      job.msg.context_token
    );
    return;
  }
  await sendQueuedText.call(this, job.from, "（bot 这条没说话，可能出岔子了，再说一次试试）", job.msg.context_token);
}

/**
 * 入站语音 → 文本。
 * 返回带标注的文本（让用户的语音"听起来"是语音），失败返回说明性文本（不吞消息）。
 */
export async function transcribeInboundVoice(this: WechatBridge,
  msg: WeixinMessage,
  opts: { onLongWait?: (phase: string) => void } = {}
): Promise<string> {
  const voices = extractInboundVoice(msg);
  if (voices.length === 0) return "";
  const parts: string[] = [];
  for (const item of voices) {
    const voice = item.voice_item ?? {};
    const seconds = typeof voice.playtime === "number" ? Math.round(voice.playtime / 1000) : undefined;

    // ── 首选：微信自带的语音转写（毫秒级、零依赖、准确率由微信保证）──
    // 抓包确认：voice_item.text 是微信**自动**转的，用户不需要点"转文字"。
    const wechatText = typeof voice.text === "string" ? voice.text.trim() : "";
    if (wechatText) {
      this.log(`语音：用微信自带转写（${wechatText.length} 字）`);
      parts.push(
        `（${userLabel()}发了一条语音${seconds ? `（${seconds} 秒）` : ""}，转写如下）\n${wechatText}`
      );
      continue;
    }
    this.log("语音：这条没有微信自带转写，回退本地 ASR");

    // 前置预检：ASR 的 maxAudioBytes 默认 4MiB，长语音（约 60 秒以上）会撞上限，
    // 与其转写失败不如直接告诉 bot「太长了」
    if (typeof seconds === "number" && seconds > 60) {
      parts.push(
        `（${userLabel()}发了一条 ${seconds} 秒的长语音，超过了语音转写上限定，这次没转。` +
          `请告诉${userLabel()}：语音太长了，让他发短一点或者打字。）`
      );
      continue;
    }
    const got = await downloadInboundImage({
      encryptQueryParam: voice.media?.encrypt_query_param,
      aesKeyBase64: voice.media?.aes_key,
      fullUrl: voice.media?.full_url,
    });
    if (!got.ok || !got.buffer) {
      this.logWarn(`入站语音下载失败：${got.code ?? "?"}`);
      parts.push(`（${userLabel()}发了一条语音，但下载失败了）`);
      continue;
    }
    if (!looksLikeSilk(got.buffer)) {
      this.logWarn("入站语音不是 SILK 头，仍尝试解码");
    }
    const wav = await silkToWav(got.buffer, { sampleRate: 16000 });
    if (!wav.ok || !wav.wav) {
      this.logWarn(`SILK 解码失败：${wav.error ?? ""}`);
      parts.push(`（${userLabel()}发了一条语音，但解码失败）`);
      continue;
    }
    // 留一份 WAV 在 inbox，方便排查准确率
    try {
      const chatConfig = loadChatbotConfig();
      const dir = join(chatConfig.workDir, "inbox");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `voice-${Date.now()}.wav`), wav.wav);
    } catch {
      // 落盘失败不影响转写
    }
    const stt = (this.ctx as unknown as { get?: (name: string) => unknown }).get?.("speechToText");
    // 等模型加载：超过 8 秒就让上层先回一句「正在听」，加载完再真正回复
    const asr = await transcribeWav(stt, wav.wav, {
      language: "zh",
      ...(opts.onLongWait ? { onLongWait: opts.onLongWait } : {}),
    });
    if (!asr.ok) {
      this.logWarn(asr.preparing ? "语音模型首次准备中（已触发后台下载/加载）" : `语音转写失败：${asr.error ?? ""}`);
      parts.push(
        asr.preparing
          ? `（${userLabel()}发了一条语音${seconds ? `（${seconds} 秒）` : ""}，但语音模型正在首次准备，这次没听成。` +
            `请如实告诉${userLabel()}：语音功能正在准备中，一会儿就好，让他稍后再发一条。）`
          : `（${userLabel()}发了一条语音${seconds ? `（${seconds} 秒）` : ""}，但转写失败：${asr.error ?? "未知原因"}）`
      );
      continue;
    }
    const spokenText = (asr.text ?? "").trim();
    const duration = seconds ?? Math.round(asr.audioSeconds ?? 0);
    parts.push(
      spokenText
        ? `（${userLabel()}发了一条语音${duration ? `，${duration} 秒` : ""}，转写如下）\n${spokenText}`
        : `（${userLabel()}发了一条语音${duration ? `，${duration} 秒` : ""}，但没听清内容）`
    );
    this.log(`语音转写成功：${spokenText.length} 字，推理 ${(asr.inferenceSeconds ?? 0).toFixed(2)}s`);
  }
  return parts.join("\n");
}

/** 数 startSeq 之后 bot 调用了几次 chat_send / send_image（用会话事件，准确且不受并发影响）。 */
export function countChatSendsSince(this: WechatBridge, agent: Agent, startSeq: number): number {
  const events = this.sessionEvents(agent);
  let count = 0;
  for (let i = startSeq; i < events.length; i++) {
    const ev = events[i] as { type?: string; data?: { name?: string } };
    if (ev.type !== "tool/call") continue;
    const name = String(ev.data?.name ?? "");
    if (name === "chat_send" || name === "send_image") count += 1;
  }
  return count;
}

export function lastTurnError(this: WechatBridge, agent: Agent, startSeq: number): string {
  const events = this.sessionEvents(agent);
  for (let i = events.length - 1; i >= startSeq; i--) {
    const ev = events[i] as {
      type?: string;
      data?: { reason?: { kind?: string; error?: { message?: string } } };
    };
    if (ev.type !== "turn/end") continue;
    if (ev.data?.reason?.kind !== "error") return "";
    const message = ev.data.reason.error?.message ?? "";
    return message.trim();
  }
  return "";
}
