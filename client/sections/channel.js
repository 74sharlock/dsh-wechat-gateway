/**
 * 渠道区：只放一个扫码按钮。
 *
 * 凭证落在哪、要不要填路径，都不该让用户操心：扫码绑定是配置的第一步，
 * 没有前置条件。
 */
import { S } from '../theme.js'

export function renderChannel(React, props) {
  const { wechatBound, busy, onStartQrBind } = props
  return React.createElement(
    'div',
    { style: S.section },
    React.createElement('div', { style: S.sectionTitle }, '渠道'),
    React.createElement(
      'div',
      { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
      React.createElement(
        'button',
        { type: 'button', style: S.btnPrimary, onClick: onStartQrBind, disabled: busy },
        wechatBound ? '重新绑定微信' : '扫码绑定微信'
      ),
      React.createElement(
        'small',
        { style: { opacity: 0.75 } },
        wechatBound ? '已绑定：微信消息会转发给聊天 bot' : '未绑定：先扫码绑定，绑完才谈得上开 bot'
      )
    )
  )
}
