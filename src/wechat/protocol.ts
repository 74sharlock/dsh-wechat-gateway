/**
 * 微信通道：iLink 机器人协议。
 *
 * Receive: long-poll POST /ilink/bot/getupdates (server holds up to 35s).
 * Send:    POST /ilink/bot/sendmessage with context_token from inbound.
 *
 * 请求头必须与 iLink 协议定义完全一致：
 *   Content-Type, AuthorizationType: ilink_bot_token, X-WECHAT-UIN (random),
 *   iLink-App-Id, iLink-App-ClientVersion, Authorization: Bearer <token>.
 */






import type { Agent } from "@deepseek-ai/dsh-agent";





/** 渠道协议版本号：须与对端协商的版本一致。 */
export const CHANNEL_VERSION = "2.4.6";
/** iLink-App-Id 协议固定值。 */
export const ILINK_APP_ID = "bot";
/** 由渠道版本号按 (major<<16)|(minor<<8)|patch 编码得到的客户端版本。 */
export const ILINK_APP_CLIENT_VERSION = 132102;
/** Default bot_agent (user-agent style) sent in base_info. */
export const BOT_AGENT = "OpenClaw";

/** Random uint32 -> decimal string -> base64, per iLink protocol. */
export function randomWechatUin(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const uint32 =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

export interface WeixinMessage {
  from_user_id?: string;
  to_user_id?: string;
  message_type?: number;
  message_state?: number;
  context_token?: string;
  group_id?: string;
  item_list?: Array<{
    image_item?: {
      media?: { encrypt_query_param?: string; aes_key?: string; full_url?: string };
      aeskey?: string;
      width?: number;
      height?: number;
    };
    voice_item?: {
      media?: { encrypt_query_param?: string; aes_key?: string; full_url?: string };
      /** 语音时长（毫秒） */
      playtime?: number;
      /** SILK 编码采样率 */
      sample_rate?: number;
      /** 微信自动转好的文字（抓包确认：不需要用户点"转文字"） */
      text?: string;
      encode_type?: number;
      bits_per_sample?: number;
    };
    type: number;
    text_item?: { text?: string };
  }>;
}

/** Extract plain text from an iLink message's item_list. */
export function extractText(msg: WeixinMessage): string {
  const parts: string[] = [];
  for (const item of msg.item_list ?? []) {
    if (item.type === 1 && item.text_item?.text) {
      parts.push(item.text_item.text);
    }
  }
  return parts.join(" ").trim();
}

/** 取入站消息里的语音条目（iLink item.type === 3 是语音）。 */
export function extractInboundVoice(
  msg: WeixinMessage
): NonNullable<WeixinMessage["item_list"]> {
  return (msg.item_list ?? []).filter((item) => item.type === 3 && item.voice_item != null);
}

/** 取入站消息里的图片条目（iLink item.type === 2 是图片）。 */
export function extractInboundImages(
  msg: WeixinMessage
): NonNullable<WeixinMessage["item_list"]> {
  return (msg.item_list ?? []).filter((item) => item.type === 2 && item.image_item != null);
}

/** Assign short aliases (1, 2, 3...) to root agents in order. */
export function buildAliasMap(roots: Agent[]): Map<string, string> {
  const map = new Map<string, string>();
  roots.forEach((agent, index) => {
    const alias = String(index + 1);
    map.set(alias, agent.id);
    map.set(`s${alias}`, agent.id);
    // Also allow the full session id itself as an alias.
    map.set(agent.id, agent.id);
  });
  return map;
}

/** Format the session list as a WeChat message: alias + status + title. */
export function formatSessionList(
  roots: Agent[],
  titleOf: (agent: Agent) => string | null,
): string {
  if (roots.length === 0) {
    return "当前没有活跃的 DSH 会话。请先打开 DSH Web GUI 并开始一个对话。";
  }
  const byCwd = new Map<
    string,
    Array<{ alias: string; id: string; status: string; title: string | null }>
  >();
  for (const agent of roots) {
    const cwd = agent.session.header.cwd || "(unknown)";
    if (!byCwd.has(cwd)) byCwd.set(cwd, []);
    // Find the numeric alias for this agent.
    let alias = "";
    for (let i = 0; i < roots.length; i++) {
      if (roots[i].id === agent.id) {
        alias = String(i + 1);
        break;
      }
    }
    byCwd.get(cwd)!.push({
      alias,
      id: agent.id,
      status: agent.status,
      title: titleOf(agent),
    });
  }
  let body = "📋 DSH 会话列表（@序号 注入；名称来自会话标题）\n\n";
  for (const [cwd, sessions] of byCwd) {
    body += `📍 ${cwd}\n`;
    for (const s of sessions) {
      body += `  @${s.alias}  [${s.status}]  ${s.title ?? "(未命名)"}\n`;
    }
    body += "\n";
  }
  body += "用法：\n  @ls  查看会话\n  @1 帮我查行情  注入到会话1\n";
  return body;
}
