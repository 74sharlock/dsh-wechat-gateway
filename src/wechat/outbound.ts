import { randomBytes } from "node:crypto";
import { writeFile, unlink } from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";





import { sendWeixinMediaByOwnChain } from "../weixin-media.js";

import type { WechatBridge } from "./bridge.js";
import { baseInfo, headers, sendText } from "./ilink.js";
import { sleep } from "./lifecycle.js";
import { SEND_BACKOFF_MS, SEND_MAX_RETRY } from "./constants.js";

/** 判断一个发送错误是不是撞了限流 / 会话未就绪。 */
export function isThrottleError(message: string | undefined): boolean {
  return /prepare failed|ret=-2/i.test(message ?? "");
}

/**
 * 发送本地媒体（图片 / 视频 / 文件）给用户。
 *
 * 走 **自建 iLink 上传链路**（src/weixin-media.ts）：
 *   ① getuploadurl（字段以 iLink 协议定义为准）
 *   ② AES-128-ECB 加密
 *   ③ CDN PUT → 取 x-encrypted-param
 *   ④ sendmessage（按协议组装 item）
 *
 * 纯文本路径完全不经过这里（sendText 保持原样）。
 * 失败返回明确 code：E_MEDIA_READ / E_GETUPLOADURL / E_ENCRYPT / E_CDN_PUT / E_SEND，
 * 绝不静默失败。
 *
 * @param toUserId 目标 wxid
 * @param filePath 本地文件绝对路径（媒体类型按扩展名推断，沿用 SDK 的 MIME 表）
 * @param text     随媒体附带的文字说明（作为独立一条 TEXT 消息先发）
 * @param contextToken 入站消息带回来的 context_token（可缺省）
 */
export async function sendMedia(this: WechatBridge,
  toUserId: string,
  filePath: string,
  text?: string,
  contextToken?: string,
  /** 语音条时长（毫秒）：只有发 .silk 语音时才需要 */
  voicePlaytimeMs?: number
): Promise<{
  ok: boolean;
  error?: string;
  code?: string;
  filekey?: string;
  messageId?: string;
  elapsedMs?: number;
}> {
  const result = await sendWeixinMediaByOwnChain({
    filePath,
    to: toUserId,
    text,
    contextToken,
    ...(voicePlaytimeMs !== undefined ? { voicePlaytimeMs } : {}),
    ctx: {
      baseUrl: this.config.baseUrl,
      headers: (jsonBody: string) => headers.call(this, jsonBody),
      baseInfo: baseInfo.call(this),
    },
  });
  if (result.ok) {
    this.log(
      `sendMedia ok: ${filePath} -> ${toUserId} filekey=${result.filekey ?? "-"} ` +
        `raw=${result.rawSize ?? "?"}B cipher=${result.cipherSize ?? "?"}B ` +
        `cdn=${result.uploadUrlSource ?? "-"} elapsed=${result.elapsedMs ?? "?"}ms`
    );
  } else {
    this.logWarn(
      `sendMedia failed step=${result.step ?? "-"} code=${result.code ?? "-"} error=${result.error ?? "-"}`
    );
  }
  return {
    ok: result.ok,
    error: result.error,
    code: result.code,
    filekey: result.filekey,
    messageId: result.messageId,
    elapsedMs: result.elapsedMs,
  };
}

/**
 * 把内存里的附件字节写成临时文件后发送，发完即删。
 * 用于 base64 / url 来源的附件（SDK 只接受本地 filePath）。
 */
export async function sendMediaBuffer(this: WechatBridge,
  toUserId: string,
  filename: string,
  bytes: Uint8Array,
  text?: string,
  contextToken?: string
): Promise<{
  ok: boolean;
  error?: string;
  code?: string;
  filekey?: string;
  messageId?: string;
  elapsedMs?: number;
}> {
  const tempPath = join(tmpdir(), `dsh-wechat-${randomBytes(8).toString("hex")}-${filename}`);
  try {
    await writeFile(tempPath, bytes);
    return await sendMedia.call(this, toUserId, tempPath, text, contextToken);
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}

/** 主动给用户发一张图片（供聊天人格的 send_image 工具调用）。 */
export async function sendImageToOwner(this: WechatBridge, path: string): Promise<{ ok: boolean; error?: string }> {
  const result = await sendMedia.call(this, this.config.userId, path, undefined, this.lastContextToken || undefined);
  if (result.ok) this.chatSendCount += 1;
  return { ok: result.ok, error: result.error };
}

/**
 * 主动给用户发一条消息（供聊天人格的 chat_send 工具调用）。
 * 用最近的入站 context_token；每次成功调用会累加 chatSendCount，
 * 让 gateway 判断「bot 自己已经发过了」，不再重复回传整段回复。
 */
/**
 * 排队发送文本：串行 + 撞限流指数退避重试 + 自动分块。
 *
 * 所有对外发送都必须走这里。iLink 对发送频率有滑动窗口限制，
 * 并发的裸发会交替失败（ret=-2），表现成「消息时有时无、像队列乱套」。
 *
 * @param toUserId 目标微信 user id
 * @param text 正文
 * @param contextToken 回复上下文令牌（会话内回复要带上）
 */
export async function sendQueuedText(this: WechatBridge,
  toUserId: string,
  text: string,
  contextToken?: string
): Promise<{ ok: boolean; error?: string }> {
  const body = (text ?? "").trim();
  if (!body) return { ok: true };

  let result: { ok: boolean; error?: string } = { ok: false };
  for (let attempt = 0; attempt <= SEND_MAX_RETRY; attempt++) {
    result = await this.runSend(() => sendTextChunked.call(this, toUserId, body, contextToken));
    if (result.ok) break;
    if (!isThrottleError(result.error)) break;
    if (attempt === SEND_MAX_RETRY) break;
    const backoff = SEND_BACKOFF_MS * (attempt + 1);
    this.logWarn(`sendQueuedText: 撞限流（${result.error}），${backoff}ms 后第 ${attempt + 1} 次重试`);
    await new Promise((resolve) => setTimeout(resolve, backoff));
  }
  return result;
}

export async function sendTextToOwner(this: WechatBridge, text: string): Promise<{ ok: boolean; error?: string }> {
  const body = (text ?? "").trim();
  if (!body) return { ok: true };

  // 走串行队列：避免和上一条并发；撞限流则指数退避重试
  let result: { ok: boolean; error?: string } = { ok: false };
  for (let attempt = 0; attempt <= SEND_MAX_RETRY; attempt++) {
    result = await this.runSend(() =>
      sendTextChunked.call(this, this.config.userId, body, this.lastContextToken || undefined)
    );
    if (result.ok) break;
    if (!isThrottleError(result.error)) break;
    if (attempt === SEND_MAX_RETRY) break;
    const backoff = SEND_BACKOFF_MS * (attempt + 1);
    this.logWarn(
      `sendTextToOwner: 撞限流（${result.error}），${backoff}ms 后第 ${attempt + 1} 次重试`
    );
    await new Promise((r) => setTimeout(r, backoff));
  }

  if (result.ok) this.chatSendCount += 1;
  return result;
}

/**
 * Send text to a user, splitting into multiple messages when too long.
 * WeChat truncates oversized single messages, so keep each chunk under a
 * safe limit and split on paragraph boundaries when possible.
 */
export async function sendTextChunked(this: WechatBridge, toUserId: string, text: string, contextToken?: string, _chunkSize = 800): Promise<{ ok: boolean; error?: string }> {
  if (!text) return { ok: true };
  const safe = 700; // conservative per-chunk char budget (header/emoji overhead)
  const chunks: string[] = [];
  // Split by paragraphs first, then pack into chunks under the budget.
  const paragraphs = text.split(/\n{2,}/);
  let current = "";
  for (const para of paragraphs) {
    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length > safe && current) {
      chunks.push(current);
      current = para;
    } else if (candidate.length > safe) {
      // Paragraph itself is too long — hard-split it.
      for (let i = 0; i < para.length; i += safe) {
        chunks.push(para.slice(i, i + safe));
      }
      current = "";
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);

  let lastError: string | undefined;
  for (const chunk of chunks) {
    const r = await sendText.call(this, toUserId, chunk, contextToken);
    if (!r.ok) lastError = r.error;
    await sleep.call(this, 200); // small gap so WeChat keeps ordering
  }
  if (lastError) return { ok: false, error: lastError };
  this.log(`sendTextChunked: sent ${chunks.length} message(s)`);
  return { ok: true };
}
