/** 聊天 Bot 的标题行与工作目录字段：目录是展开其余 bot 配置的前提。 */
import { S } from '../theme.js'

export function renderBotHeader(React, props) {
  const { config, botOpen, setBotOpen, patch, onOpenDeleteHelp } = props
  return React.createElement(
    'div',
    { style: S.row },
    React.createElement(
      'span',
      { style: { display: 'grid', gap: 3 } },
      React.createElement(
        'span',
        { style: { fontWeight: 600, fontSize: 15, display: 'inline-flex', alignItems: 'center', gap: 8 } },
        React.createElement('span', { style: { cursor: 'pointer' }, onClick: () => setBotOpen(!botOpen) }, (botOpen ? '▾ ' : '▸ ') + '聊天 Bot'),
        React.createElement('span', { style: S.chip }, config.chatEnabled === false ? '已关闭' : '已启用'),
        // 删除说明入口放在标题行尾：它是「说明」，不该混进下面的操作区
        React.createElement(
          'small',
          {
            style: { fontWeight: 400, fontSize: 12, color: 'var(--accent-color, #4c6ef5)', cursor: 'pointer', textDecoration: 'underline' },
            onClick: onOpenDeleteHelp,
          },
          '如何删除 bot？'
        )
      ),
      React.createElement(
        'small',
        { style: S.hint },
        '启用后会创建一个 DSH 对话专门回复微信消息；关闭则只保留命令模式'
      )
    ),
    React.createElement('input', {
      type: 'checkbox',
      checked: config.chatEnabled !== false,
      onChange: (event) => {
        patch('chatEnabled', event.target.checked)
        setBotOpen(event.target.checked)
      },
    })
  )
}
