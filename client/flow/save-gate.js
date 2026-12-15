/**
 * 保存前置链：缺什么就带用户去补什么。
 *
 * 现在只剩一环——微信绑定（渠道不通就没人收消息）。bot 的数据目录是固定的，
 * 不再需要用户选，所以这里没有目录校验。
 */

export const GATE = {
  WECHAT_UNBOUND: 'WECHAT_UNBOUND',
}

/** 判定当前还缺哪一步；全部就绪返回 null。 */
export function nextGate(state) {
  const { wechatBound } = state
  if (!wechatBound) {
    return { code: GATE.WECHAT_UNBOUND, text: '还没绑定微信：先扫码绑定，绑完自动继续保存' }
  }
  return null
}
