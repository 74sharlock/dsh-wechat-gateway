/** 微信媒体上传/发送用到的常量、错误码与类型。 */
/** 上传媒体类型（与 SDK api/types.js 的 UploadMediaType 一致）。 */
export const UPLOAD_MEDIA_TYPE = { IMAGE: 1, VIDEO: 2, FILE: 3, VOICE: 4 } as const;
/** 消息条目类型（与 SDK api/types.js 的 MessageItemType 一致）。 */
export const MESSAGE_ITEM_TYPE = { IMAGE: 2, VOICE: 3, FILE: 4, VIDEO: 5 } as const;
/** 消息类型/状态（与 SDK 一致：BOT / FINISH）。 */
export const MESSAGE_TYPE_BOT = 2;
export const MESSAGE_STATE_FINISH = 2;

export const CDN_MAX_ATTEMPTS = 3;
export const DEFAULT_TIMEOUT_MS = 20000;

export type WeixinMediaErrorCode =
  | "E_MEDIA_READ"
  | "E_EMPTY_FILE"
  | "E_GETUPLOADURL"
  | "E_GETUPLOADURL_EMPTY"
  | "E_ENCRYPT"
  | "E_CDN_PUT"
  | "E_CDN_PUT_NO_PARAM"
  | "E_SEND";

export interface WeixinMediaResult {
  ok: boolean;
  code?: WeixinMediaErrorCode;
  /** 失败发生在第几步：read / getuploadurl / encrypt / cdn_put / send。 */
  step?: "read" | "getuploadurl" | "encrypt" | "cdn_put" | "send";
  error?: string;
  filekey?: string;
  rawSize?: number;
  cipherSize?: number;
  /** 上传地址来源：服务端给 full_url 就不用自己拼。 */
  uploadUrlSource?: "upload_full_url" | "upload_param";
  cdnStatus?: number;
  /** 媒体发送成功时的 client_id（等价 SDK 的 messageId）。 */
  messageId?: string;
  elapsedMs?: number;
}

export interface WeixinMediaRequestContext {
  /** iLink 基础地址，如 https://ilinkai.weixin.qq.com */
  baseUrl: string;
  /**
   * 请求头构造器 —— 直接复用 WechatBridge 的 headers，避免把 bot token /
   * X-WECHAT-UIN / iLink-App-* 这套头在第二个地方重写一遍。
   */
  headers: (jsonBody: string) => Record<string, string>;
  /** request body 里的 base_info（复用 WechatBridge.baseInfo）。 */
  baseInfo: Record<string, string>;
  /** CDN 基地址（仅在服务端只返回 upload_param 时才用得到）。 */
  cdnBaseUrl?: string;
  timeoutMs?: number;
}

/**
 * 把本地文件发到微信。永不抛错，全部失败走返回值 + 明确 code。
 */
