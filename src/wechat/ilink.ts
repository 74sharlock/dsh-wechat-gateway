import { randomBytes } from "node:crypto";










import type { WechatBridge } from "./bridge.js";
import { WeixinMessage, CHANNEL_VERSION, ILINK_APP_ID, ILINK_APP_CLIENT_VERSION, BOT_AGENT, randomWechatUin } from "./protocol.js";

/** Build iLink request headers. */
export function headers(this: WechatBridge, body: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "AuthorizationType": "ilink_bot_token",
    "Content-Length": String(Buffer.byteLength(body, "utf-8")),
    "X-WECHAT-UIN": randomWechatUin(),
    "iLink-App-Id": this.config.ilinkAppId ?? ILINK_APP_ID,
    "iLink-App-ClientVersion": String(
      this.config.ilinkAppClientVersion ?? ILINK_APP_CLIENT_VERSION,
    ),
    "Authorization": `Bearer ${this.config.botToken.trim()}`,
  };
}

export function baseInfo(this: WechatBridge): Record<string, string> {
  return { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT };
}

/** Long-poll getUpdates; resolves on timeout with empty list (normal). */
export async function getUpdates(this: WechatBridge, timeoutMs: number): Promise<{
  msgs: WeixinMessage[];
  get_updates_buf?: string;
}> {
  const body = JSON.stringify({
    get_updates_buf: this.getUpdatesBuf,
    base_info: baseInfo.call(this),
  });
  try {
    const res = await fetch(`${this.config.baseUrl}/ilink/bot/getupdates`, {
      method: "POST",
      headers: headers.call(this, body),
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    const resp = JSON.parse(text) as {
      ret?: number;
      errmsg?: string;
      msgs?: WeixinMessage[];
      get_updates_buf?: string;
      sync_buf?: string;
    };
    // 服务端用 ret 表达失败（例如限流 ret=-2）。早先不检查，失败会被当成「没有新消息」。
    if (resp.ret !== undefined && resp.ret !== 0) {
      throw new Error(`getupdates ret=${resp.ret} errmsg=${resp.errmsg ?? ""}`);
    }
    return {
      msgs: resp.msgs ?? [],
      get_updates_buf: resp.get_updates_buf,
    };
  } catch (err) {
    // 长轮询超时是正常的：服务端会把请求挂到超时再返回，客户端 AbortError 属于预期。
    // 但其它异常（网络断、DNS、401、5xx）必须往上抛 —— 早先一律当成「没消息」吞掉，
    // 结果连接坏了完全无感，界面只显示「暂时无法连接」，日志里一个字都没有。
    const name = (err as { name?: string })?.name ?? "";
    if (name === "TimeoutError" || name === "AbortError") {
      return { msgs: [], get_updates_buf: undefined };
    }
    throw err;
  }
}

/** Send a text message to a user (single message, no chunking). */
export async function sendText(this: WechatBridge, toUserId: string, text: string, contextToken?: string): Promise<{ ok: boolean; error?: string }> {
  const body = JSON.stringify({
    msg: {
      from_user_id: "",
      to_user_id: toUserId,
      client_id: `dsh-wechat-gateway-${randomBytes(8).toString("hex")}`,
      message_type: 2,
      message_state: 2,
      context_token: contextToken ?? "",
      item_list: [{ type: 1, text_item: { text } }],
    },
    base_info: baseInfo.call(this),
  });
  try {
    const res = await fetch(`${this.config.baseUrl}/ilink/bot/sendmessage`, {
      method: "POST",
      headers: headers.call(this, body),
      body,
      signal: AbortSignal.timeout(15000),
    });
    const text_resp = await res.text();
    const resp = JSON.parse(text_resp) as { ret?: number; errmsg?: string };
    if (resp.ret !== undefined && resp.ret !== 0) {
      return { ok: false, error: `ret=${resp.ret} errmsg=${resp.errmsg ?? ""}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
