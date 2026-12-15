/** 顶部状态条：微信通道状态、bot 名字、刷新按钮。 */
import { S } from '../theme.js'

export function renderStatusBar(React, props) {
  const { wechat, bot, busy, onRefresh } = props
  return React.createElement(
    'div',
    { style: S.row },
    React.createElement(
      'span',
      { style: { fontSize: 13 } },
      React.createElement(
        'span',
        { style: wechat.running ? S.badgeOk : S.badgeBad },
        wechat.running ? '● 微信已连接' : wechat.configured ? '● 微信已配置，通道未启动' : '● 还没绑定微信'
      ),
      bot.name
        ? React.createElement(
            'span',
            { style: { marginLeft: 12, opacity: 0.75 } },
            'bot：' + bot.name + (bot.alive ? '（已唤醒）' : '（未唤醒，收到消息会自动唤醒）')
          )
        : null
    ),
    React.createElement('button', { type: 'button', style: S.btn, onClick: onRefresh, disabled: busy }, '刷新状态')
  )
}
