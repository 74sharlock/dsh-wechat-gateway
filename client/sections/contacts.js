/**
 * 可派活的会话勾选区（通讯录）。
 *
 * 只有「允许派活」打开时才渲染，规则是：能看见通讯录 ⇔ 派活一定已开启。
 * 否则会出现「勾了却没效果」的误判，而且这一大块很占地方。
 */
import { S } from '../theme.js'

export function renderContacts(React, props) {
  const { config, sessions, toggleSession } = props
  const contacts = config.contacts || {}
  const selectedIds = new Set(Object.values(contacts).map((v) => String(v)))
  return React.createElement(
    'div',
    { style: S.section },
    React.createElement('div', { style: S.sectionTitle }, '可派活的会话'),
    React.createElement(
      'small',
      { style: S.hint },
      sessions.length === 0
        ? '当前没有可派活的会话'
        : '● 在线 / ○ 离线。勾选后 bot 可以用「找某某」让人干活（已选 ' + Object.keys(contacts).length + ' 个）'
    ),
    sessions.length > 0
      ? React.createElement(
          'div',
          { style: S.sessionList },
          sessions.map((row) => {
            const alias = Array.isArray(row.aliases) && row.aliases.length > 0 ? row.aliases.join(' / ') : ''
            return React.createElement(
              'label',
              { key: row.id, style: S.sessionRow },
              React.createElement('input', {
                type: 'checkbox',
                checked: selectedIds.has(row.id),
                onChange: () => toggleSession(row.id),
              }),
              React.createElement('span', { style: row.live ? S.badgeOk : { opacity: 0.45 } }, row.live ? '●' : '○'),
              React.createElement('span', { style: alias ? S.aliasName : null }, alias || row.title),
              alias ? React.createElement('span', { style: S.mono }, row.title) : null,
              row.workspace ? React.createElement('span', { style: S.mono }, row.workspace) : null,
              React.createElement('span', { style: S.mono }, row.id.slice(0, 14) + '…')
            )
          })
        )
      : null
  )
}
