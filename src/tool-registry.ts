/**
 * 工具注册用的小登记表（叶子模块，不依赖其它模块，避免循环引用）。
 *
 * 为什么需要它：人格工具要在「投递消息给 bot」时自检补注册，而发送能力在微信
 * 通道那一层，chatbot 不能反向依赖 wechat。于是把「怎么发」注册进来，用到时取。
 * 另外记录 wechat_send 的注销句柄：bot 会话不该有这条通用通道工具，
 * 但它可能在建 bot 之前就已经挂上了，需要能摘掉。
 */

/** 人格工具需要的发送能力（由 index.ts 在启动时注入）。 */
export interface ChatToolBridge {
  sendText: (text: string) => Promise<{ ok: boolean; error?: string }>;
  sendImage: (path: string) => Promise<{ ok: boolean; error?: string }>;
}

let bridgeProvider: (() => ChatToolBridge | undefined) | undefined;

export function setChatToolBridgeProvider(provider: () => ChatToolBridge | undefined): void {
  bridgeProvider = provider;
}

export function currentChatToolBridge(): ChatToolBridge | undefined {
  return bridgeProvider?.();
}

/** agent.id → wechat_send 的注销函数。 */
const wechatSendDisposers = new Map<string, () => void>();

export function setWechatSendDisposer(agentId: string, dispose: () => void): void {
  wechatSendDisposers.set(agentId, dispose);
}

export function clearWechatSendDisposer(agentId: string): void {
  wechatSendDisposers.delete(agentId);
}

/** 摘掉某个 agent 上的 wechat_send（已摘过就什么都不做）。 */
export function stripWechatSend(agentId: string): void {
  const dispose = wechatSendDisposers.get(agentId);
  if (!dispose) return;
  wechatSendDisposers.delete(agentId);
  try {
    dispose();
  } catch {
    /* 注销失败不影响后续流程 */
  }
}
