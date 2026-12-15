/**
 * 本插件的公共类型。
 */

/** 出站附件（已归一化，微信发图/发文件都用这个形态）。 */
export interface OutboundAttachment {
  filename: string;
  path?: string;
  content?: Buffer;
  contentType?: string;
}

/** iLink 微信通道配置。 */
export interface WechatConfig {
  /** bot 令牌，扫码后由服务端下发 */
  botToken: string;
  /** bot 账号 id，形如 xxx@im.bot */
  botId: string;
  /** 使用者的微信 user id：来自这个 id 的消息才当指令 */
  userId: string;
  /** iLink 接口基址 */
  baseUrl: string;
  /** 配置文件路径，用于读写令牌状态 */
  configPath?: string;
  /** iLink 渠道 app id */
  ilinkAppId?: string;
  /** iLink app client version */
  ilinkAppClientVersion?: number;
}
