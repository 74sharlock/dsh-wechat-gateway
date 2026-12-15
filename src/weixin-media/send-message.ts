/** 发送消息接口：POST /ilink/bot/sendmessage。 */
﻿/**
 * 微信媒体发送（图片 / 视频 / 文件）—— 自建上传链路。
 *
 * 为什么自己实现：上游 SDK 的媒体发送入口都间接依赖一个可选的宿主运行时包，
 * 装上它会连带大量重依赖（浏览器自动化、图像处理等），污染网关依赖树。
 * 因此只复用 SDK 里不牵连该宿主包的三个纯函数原件，其余四步自行实现：
 *
 *   ① getuploadurl   取上传参数
 *   ② AES-128-ECB    加密文件并计算密文长度
 *   ③ CDN PUT        上传并取回 x-encrypted-param
 *   ④ sendmessage    按协议组装 item 发出
 *
 * 纯文本通道完全不经过本文件。
 *
 * 每一步都有独立错误码（失败绝不静默）：
 *   E_MEDIA_READ        读文件失败/不是文件
 *   E_EMPTY_FILE        文件为空
 *   E_GETUPLOADURL      取上传地址请求失败（HTTP/网络/JSON）
 *   E_GETUPLOADURL_EMPTY 取地址成功但既没有 upload_full_url 也没有 upload_param
 *   E_ENCRYPT           AES-128-ECB 加密失败
 *   E_CDN_PUT           CDN 上传失败（含 HTTP 状态/重试次数）
 *   E_CDN_PUT_NO_PARAM  CDN 上传 200 但响应缺 x-encrypted-param 头
 *   E_SEND              发消息失败（ret != 0 / HTTP / 网络）
 */




import type { WeixinMediaRequestContext } from "./types.js";

/** POST /ilink/bot/sendmessage，返回 {ok, error?}。 */
export async function postSendMessage(
  body: string,
  ctx: WeixinMediaRequestContext,
  timeoutMs: number
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${ctx.baseUrl}/ilink/bot/sendmessage`, {
      method: "POST",
      headers: ctx.headers(body),
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await res.text();
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${raw.slice(0, 300)}` };
    let resp: { ret?: number; errmsg?: string };
    try {
      resp = JSON.parse(raw);
    } catch {
      return { ok: false, error: `响应不是 JSON：${raw.slice(0, 200)}` };
    }
    if (typeof resp.ret === "number" && resp.ret !== 0) {
      return { ok: false, error: `ret=${resp.ret} errmsg=${resp.errmsg ?? "(none)"}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

