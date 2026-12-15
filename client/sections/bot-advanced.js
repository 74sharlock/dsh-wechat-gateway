/** bot 的能力开关与回复形式。 */
import { S } from '../theme.js'
import { makeAtoms } from '../ui/atoms.js'

export function renderBotAdvanced(React, props) {
  const { Field, Toggle } = makeAtoms(React)
  // afterDispatch：通讯录要在「允许派活」下面紧接着显示，由调用方决定传不传
  const { config, patch, afterDispatch } = props

  const memoryMode =
    config.botMemory !== false
      ? React.createElement(
          Field,
          {
            label: '记忆注入方式',
            hint: '自动：记忆少时全文注入，多了只给摘要、需要时按条目 ID 展开；全量：每轮都注入全文，更费 token',
          },
          React.createElement(
            'select',
            {
              style: S.input,
              value: config.botMemoryMode || 'auto',
              onChange: (e) => patch('botMemoryMode', e.target.value),
            },
            [
              ['auto', '自动（推荐）'],
              ['full', '全量注入'],
            ].map(([v, l]) => React.createElement('option', { key: v, value: v }, l))
          )
        )
      : null

  const segments = React.createElement(
    Field,
    { label: '回复分段', hint: '一条回复拆成几条微信消息' },
    React.createElement(
      'select',
      {
        style: S.input,
        value: config.botSegments || '',
        onChange: (e) => patch('botSegments', e.target.value),
      },
      [
        ['2-4', '2~4 条（默认）'],
        ['1', '合成一条'],
        ['2', '2 条'],
        ['unlimited', '不限'],
      ].map(([v, l]) => React.createElement('option', { key: v, value: v }, l))
    )
  )

  // 语音没有开关（恒开），用固定提示把风险讲清楚；图片也一样不设开关，
  // 但只在真的发不出去时才提示用户，空闲时不打扰。
  const mediaNotes = React.createElement(
    'div',
    { key: 'media-notes', style: { display: 'grid', gap: 4 } },
    React.createElement(
      'small',
      { style: S.hint },
      '微信语音：转写用的是微信自带接口，微信随时可能改策略导致转写失效；转不出文字时这条语音会被丢弃，并回你一句说明。'
    )
  )

  return [
    React.createElement('div', { key: 'cap-title', style: S.sectionTitle }, '能力开关'),
    mediaNotes,
    React.createElement(Toggle, {
      key: 'dispatch',
      label: '允许派活',
      hint: '开启后 bot 能把任务派给通讯录里的其它会话（相当于让它替你指挥别的会话）。默认关闭',
      value: config.botAllowDispatch === true,
      onChange: (v) => patch('botAllowDispatch', v),
    }),
    // 通讯录是「派活」的子配置：派活没开启时显示会造成「填了却不生效」的误判
    config.botAllowDispatch === true ? afterDispatch || null : null,
    React.createElement(Toggle, {
      key: 'memory',
      label: '长期记忆',
      hint: '开启：每轮注入 MEMORY.md，bot 能记住你说过的事（更贵）；关闭：每轮都是初次见面（更省）',
      value: config.botMemory !== false,
      onChange: (v) => patch('botMemory', v),
    }),
    memoryMode,
    segments,
  ]
}
