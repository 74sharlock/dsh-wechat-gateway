/**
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
import { readFileSync, statSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

import { aesEcbPaddedSize, encryptAesEcb } from "@tencent-weixin/openclaw-weixin/dist/src/cdn/aes-ecb.js";
import { buildCdnUploadUrl } from "@tencent-weixin/openclaw-weixin/dist/src/cdn/cdn-url.js";
import { getMimeFromFilename } from "@tencent-weixin/openclaw-weixin/dist/src/media/mime.js";

import type { WeixinMediaRequestContext, WeixinMediaResult } from "./weixin-media/types.js";
import { DEFAULT_TIMEOUT_MS, MESSAGE_STATE_FINISH, MESSAGE_TYPE_BOT, UPLOAD_MEDIA_TYPE } from "./weixin-media/types.js";
import { postSendMessage } from "./weixin-media/send-message.js";
import { putCiphertextToCdn } from "./weixin-media/cdn.js";
import { buildMediaItem } from "./weixin-media/item.js";

export async function sendWeixinMediaByOwnChain(params: {
  /** 语音条时长（毫秒）—— 只有发 .silk 语音时才需要 */
  voicePlaytimeMs?: number;
  filePath: string;
  to: string;
  text?: string;
  contextToken?: string;
  ctx: WeixinMediaRequestContext;
}): Promise<WeixinMediaResult> {
  const started = Date.now();
  const { filePath, to, text, contextToken, ctx, voicePlaytimeMs } = params;
  const timeoutMs = ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const done = (r: Omit<WeixinMediaResult, "elapsedMs">): WeixinMediaResult => ({
    ...r,
    elapsedMs: Date.now() - started,
  });

  // ── 0) 读文件 + 定媒体类型 ─────────────────────────────────────────────
  let plaintext: Buffer;
  try {
    const st = statSync(filePath);
    if (!st.isFile()) {
      return done({ ok: false, code: "E_MEDIA_READ", step: "read", error: `不是文件：${filePath}` });
    }
    plaintext = readFileSync(filePath);
  } catch (err) {
    return done({
      ok: false,
      code: "E_MEDIA_READ",
      step: "read",
      error: `读取失败：${err instanceof Error ? err.message : String(err)}`,
    });
  }
  if (plaintext.length === 0) {
    return done({ ok: false, code: "E_EMPTY_FILE", step: "read", error: "文件为空" });
  }

  const mime = getMimeFromFilename(filePath);
  const isImage = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");
  // 语音条：微信语音走 SILK（扩展名 .silk 或 mime 标成 audio/silk）
  const isVoice =
    /\.silk$/i.test(filePath) || mime === "audio/silk" || mime === "audio/x-silk";
  const mediaType = isVoice
    ? UPLOAD_MEDIA_TYPE.VOICE
    : isImage
      ? UPLOAD_MEDIA_TYPE.IMAGE
      : isVideo
        ? UPLOAD_MEDIA_TYPE.VIDEO
        : UPLOAD_MEDIA_TYPE.FILE;

  const rawSize = plaintext.length;
  const rawfilemd5 = createHash("md5").update(plaintext).digest("hex");
  const cipherSize = aesEcbPaddedSize(rawSize);
  const filekey = randomBytes(16).toString("hex");
  const aeskey = randomBytes(16);
  const aeskeyHex = aeskey.toString("hex");

  // ── 1) getuploadurl（逐字段对齐 SDK api.js getUploadUrl）──────────────
  const uploadReqBody = JSON.stringify({
    filekey,
    media_type: mediaType,
    to_user_id: to,
    rawsize: rawSize,
    rawfilemd5,
    filesize: cipherSize,
    no_need_thumb: true,
    aeskey: aeskeyHex,
    base_info: ctx.baseInfo,
  });

  let uploadResp: {
    upload_full_url?: string;
    upload_param?: string;
    ret?: number;
    errmsg?: string;
  };
  try {
    const res = await fetch(`${ctx.baseUrl}/ilink/bot/getuploadurl`, {
      method: "POST",
      headers: ctx.headers(uploadReqBody),
      body: uploadReqBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await res.text();
    if (!res.ok) {
      return done({
        ok: false,
        code: "E_GETUPLOADURL",
        step: "getuploadurl",
        error: `HTTP ${res.status}: ${raw.slice(0, 300)}`,
        filekey,
        rawSize,
        cipherSize,
      });
    }
    uploadResp = JSON.parse(raw);
    if (typeof uploadResp.ret === "number" && uploadResp.ret !== 0) {
      return done({
        ok: false,
        code: "E_GETUPLOADURL",
        step: "getuploadurl",
        error: `ret=${uploadResp.ret} errmsg=${uploadResp.errmsg ?? "(none)"}`,
        filekey,
        rawSize,
        cipherSize,
      });
    }
  } catch (err) {
    return done({
      ok: false,
      code: "E_GETUPLOADURL",
      step: "getuploadurl",
      error: err instanceof Error ? err.message : String(err),
      filekey,
      rawSize,
      cipherSize,
    });
  }

  const uploadFullUrl = uploadResp.upload_full_url?.trim();
  const uploadParam = uploadResp.upload_param;
  const cdnBaseUrl = ctx.cdnBaseUrl ?? "https://novac2c.cdn.weixin.qq.com/c2c";
  let cdnUrl: string;
  if (uploadFullUrl) {
    cdnUrl = uploadFullUrl;
  } else if (uploadParam) {
    cdnUrl = buildCdnUploadUrl({ cdnBaseUrl, uploadParam, filekey });
  } else {
    return done({
      ok: false,
      code: "E_GETUPLOADURL_EMPTY",
      step: "getuploadurl",
      error: `响应里既无 upload_full_url 也无 upload_param：${JSON.stringify(uploadResp).slice(0, 300)}`,
      filekey,
      rawSize,
      cipherSize,
    });
  }

  // ── 2) AES-128-ECB 加密（PKCS7）────────────────────────────────────────
  let ciphertext: Buffer;
  try {
    ciphertext = encryptAesEcb(plaintext, aeskey);
  } catch (err) {
    return done({
      ok: false,
      code: "E_ENCRYPT",
      step: "encrypt",
      error: err instanceof Error ? err.message : String(err),
      filekey,
      rawSize,
      cipherSize,
    });
  }

  const cdn = await putCiphertextToCdn({ cdnUrl, ciphertext, timeoutMs });
  if (!cdn.ok) {
    return done({
      ok: false,
      code: "E_CDN_PUT",
      step: "cdn_put",
      error: cdn.error || "CDN 上传失败",
      filekey,
      rawSize,
      cipherSize,
      cdnStatus: cdn.status,
      uploadUrlSource: uploadFullUrl ? "upload_full_url" : "upload_param",
    });
  }
  const downloadParam = cdn.downloadParam as string;
  const cdnStatus = cdn.status;


  // ── 4) sendmessage（item 结构与 SDK sendImage/Video/FileMessageWeixin 一致）──
  // 注意：aes_key 是「aeskey 十六进制字符串」的 base64，不是原始 16 字节的 base64
  // —— 这是 SDK 的实际行为（Buffer.from(uploaded.aeskey) 里 aeskey 是 hex 串）。
  const media = {
    encrypt_query_param: downloadParam,
    aes_key: Buffer.from(aeskeyHex).toString("base64"),
    encrypt_type: 1,
  };

  const mediaItem = buildMediaItem({ isVoice, isImage, isVideo, media, cipherSize, rawSize, filePath, voicePlaytimeMs });
  const clientId = `dsh-wechat-gateway-${randomBytes(8).toString("hex")}`;

  // 文字与媒体分两条发（item_list 每次只放一个 item）
  if (text && text.trim()) {
    const textBody = JSON.stringify({
      msg: {
        from_user_id: "",
        to_user_id: to,
        client_id: `dsh-wechat-gateway-${randomBytes(8).toString("hex")}`,
        message_type: MESSAGE_TYPE_BOT,
        message_state: MESSAGE_STATE_FINISH,
        context_token: contextToken ?? undefined,
        item_list: [{ type: 1, text_item: { text } }],
      },
      base_info: ctx.baseInfo,
    });
    const textResult = await postSendMessage(textBody, ctx, timeoutMs);
    if (!textResult.ok) {
      return done({
        ok: false,
        code: "E_SEND",
        step: "send",
        error: `文字说明发送失败：${textResult.error}（媒体已上传未发送）`,
        filekey,
        rawSize,
        cipherSize,
        cdnStatus,
        uploadUrlSource: uploadFullUrl ? "upload_full_url" : "upload_param",
      });
    }
  }

  const mediaBody = JSON.stringify({
    msg: {
      from_user_id: "",
      to_user_id: to,
      client_id: clientId,
      message_type: MESSAGE_TYPE_BOT,
      message_state: MESSAGE_STATE_FINISH,
      context_token: contextToken ?? undefined,
      item_list: [mediaItem],
    },
    base_info: ctx.baseInfo,
  });
  const sendResult = await postSendMessage(mediaBody, ctx, timeoutMs);
  if (!sendResult.ok) {
    return done({
      ok: false,
      code: "E_SEND",
      step: "send",
      error: sendResult.error,
      filekey,
      rawSize,
      cipherSize,
      cdnStatus,
      uploadUrlSource: uploadFullUrl ? "upload_full_url" : "upload_param",
    });
  }

  return done({
    ok: true,
    filekey,
    rawSize,
    cipherSize,
    cdnStatus,
    uploadUrlSource: uploadFullUrl ? "upload_full_url" : "upload_param",
    messageId: clientId,
  });
}

