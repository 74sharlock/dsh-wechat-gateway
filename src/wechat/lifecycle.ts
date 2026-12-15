










import type { WechatBridge } from "./bridge.js";
import { baseInfo, getUpdates, headers } from "./ilink.js";
import { handleMessage } from "./router.js";

/** Notify the iLink server that this channel client started. */
export async function notifyStart(this: WechatBridge): Promise<void> {
  const body = JSON.stringify({ base_info: baseInfo.call(this) });
  try {
    const res = await fetch(`${this.config.baseUrl}/ilink/bot/msg/notifystart`, {
      method: "POST",
      headers: headers.call(this, body),
      body,
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text();
    this.log(`notifyStart (${text.length} chars)`);
  } catch (err) {
    this.logWarn("notifyStart failed (ignored)", err);
  }
}

export async function pollLoop(this: WechatBridge): Promise<void> {
  let consecutiveErrors = 0;
  while (this.running) {
    try {
      const { msgs, get_updates_buf } = await getUpdates.call(this, 35000);
      if (get_updates_buf && get_updates_buf !== "") {
        this.getUpdatesBuf = get_updates_buf;
      }
      if (consecutiveErrors > 0) {
        this.logStartup(`getupdates recovered after ${consecutiveErrors} consecutive errors`);
        consecutiveErrors = 0;
      }
      // 消息逐条处理，但不让某一条拖住轮询：handleMessage 里凡是慢操作都应当自己入队。
      for (const msg of msgs ?? []) {
        try {
          await handleMessage.call(this, msg);
        } catch (err) {
          // 单条消息处理失败不该让整个轮询停摆
          this.logWarn("handleMessage failed", err);
        }
      }
    } catch (err) {
      consecutiveErrors += 1;
      const message = err instanceof Error ? err.message : String(err);
      // 前 3 次只记日志，之后每次都明确告警 —— 免得通道已经断了却没人知道
      if (consecutiveErrors <= 3) {
        this.logWarn(`getupdates error (连续 ${consecutiveErrors} 次): ${message}`);
      } else {
        this.logWarn(`getupdates 仍然失败 (连续 ${consecutiveErrors} 次): ${message}`);
      }
      if (!this.running) break;
      // 退避：连续失败越久等越久，最多 30 秒，避免把服务端打得更死
      const backoff = Math.min(2000 * consecutiveErrors, 30000);
      await sleep.call(this, backoff);
    }
  }
  this.logStartup("WeChat poll loop ended");
}

export function sleep(this: WechatBridge, ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
