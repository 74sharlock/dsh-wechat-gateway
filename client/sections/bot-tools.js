/**
 * bot 能用哪些工具的勾选区。
 *
 * 只列宿主工具（DeepSeek Harness 自带 / 第三方两类，用 tab 切换）：bot 自己的工具
 * （发消息、记忆、发图）恒在，不列出来也不允许取消——列了反而会被误清空，让 bot 直接哑掉。
 *
 * 空数组在配置里表示「没配过，用默认值」，所以「全不勾」要用哨兵值显式表达。
 */
import { S, TONE } from '../theme.js'

/** 「一个都不勾」的哨兵：空数组在 schema 里等于未配置，必须用非空值表达。 */
export const NO_TOOL_SENTINEL = '@none'

const LIST_MAX_HEIGHT = 300

/** 区块标题：与上方各表单字段的 label 完全同款（同一套视觉层级，不再另起字号）。 */
const TITLE = S.labelText

function isExplicitEmpty(list) {
  return Array.isArray(list) && list.length === 1 && list[0] === NO_TOOL_SENTINEL
}

/** 当前生效的勾选集合：用户没配过就用服务端给的默认值。 */
export function currentSelection(config, toolData) {
  const list = config && config.botTools
  if (isExplicitEmpty(list)) return new Set()
  if (Array.isArray(list) && list.length > 0) return new Set(list)
  return new Set(toolData.defaults || [])
}

function tabButton(React, key, label, count, active, onPick) {
  return React.createElement(
    'button',
    {
      key,
      type: 'button',
      onClick: onPick,
      style: {
        padding: '6px 12px',
        border: 'none',
        borderBottom: active ? '2px solid var(--accent-color, #4c6ef5)' : '2px solid transparent',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        font: 'inherit',
        fontSize: 13,
        fontWeight: active ? 600 : 400,
        opacity: active ? 1 : 0.55,
        whiteSpace: 'nowrap',
      },
    },
    `${label}（${count}）`
  )
}

function renderRow(React, tool, selected, onToggle) {
  return React.createElement(
    'label',
    { key: tool.name, style: { ...S.sessionRow, alignItems: 'flex-start', padding: '6px 0' } },
    React.createElement('input', {
      type: 'checkbox',
      checked: selected.has(tool.name),
      onChange: () => onToggle(tool.name),
      style: { marginTop: 3 },
    }),
    React.createElement(
      'span',
      { style: { display: 'grid', gap: 2, minWidth: 0 } },
      React.createElement(
        'span',
        { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
        React.createElement('code', { style: { ...S.mono, opacity: 0.95, fontSize: 12 } }, tool.name),
        tool.writeLike
          ? React.createElement(
              'span',
              { style: { ...S.chip, color: TONE.error.fg, borderColor: TONE.error.border } },
              '会改动机器'
            )
          : null
      ),
      tool.description
        ? React.createElement('small', { style: { ...S.hint, margin: 0, opacity: 0.55 } }, tool.description)
        : null
    )
  )
}

export function renderBotTools(React, props) {
  const { config, patch, toolData, toolLoading, toolError, onReload, tab, setTab } = props
  const botExists = !toolData || toolData.botExists !== false

  if (!botExists) {
    return [
      React.createElement(
        'div',
        { key: 'tools', style: S.section },
        React.createElement('div', { style: TITLE }, 'bot 能用的工具'),
        React.createElement('small', { style: S.hint }, '还没有 bot：先保存配置把 bot 建出来，再回来勾选工具。')
      ),
    ]
  }

  const all = (toolData && toolData.tools) || []
  const builtin = all.filter((tool) => tool.group === 'builtin')
  const third = all.filter((tool) => tool.group !== 'builtin')
  const selected = currentSelection(config, toolData || {})
  const activeTab = tab === 'third' ? 'third' : 'builtin'
  const shown = activeTab === 'third' ? third : builtin

  const setSelection = (names) => {
    const unique = [...new Set(names)]
    patch('botTools', unique.length > 0 ? unique : [NO_TOOL_SENTINEL])
  }
  const onToggle = (name) => {
    const next = new Set(selected)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    setSelection([...next])
  }

  const head = React.createElement(
    'div',
    { key: 'head', style: { ...S.row, alignItems: 'baseline' } },
    React.createElement(
      'div',
      { style: { display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' } },
      React.createElement('span', { style: TITLE }, 'bot 能用的工具'),
      React.createElement('span', { style: S.mono }, `已选 ${selected.size} / ${all.length}`)
    ),
    React.createElement(
      'div',
      { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
      React.createElement('button', { type: 'button', style: S.btn, onClick: onReload }, '重新读取'),
      React.createElement(
        'button',
        { type: 'button', style: S.btn, onClick: () => setSelection(all.map((tool) => tool.name)) },
        '全选'
      ),
      React.createElement('button', { type: 'button', style: S.btn, onClick: () => setSelection([]) }, '清空'),
      React.createElement(
        'button',
        {
          type: 'button',
          style: S.btn,
          onClick: () => setSelection((toolData && toolData.defaults) || []),
        },
        '恢复默认'
      )
    )
  )

  const tabs = React.createElement(
    'div',
    { key: 'tabs', style: { display: 'flex', gap: 4, borderBottom: '1px solid var(--border-color, #d8d8d8)' } },
    tabButton(React, 'builtin', 'DeepSeek Harness 自带', builtin.length, activeTab === 'builtin', () =>
      setTab('builtin')
    ),
    tabButton(React, 'third', '第三方', third.length, activeTab === 'third', () => setTab('third'))
  )

  const warning = React.createElement(
    'div',
    {
      key: 'warning',
      style: {
        ...S.hint,
        color: TONE.error.fg,
        fontWeight: 600,
        border: `1px solid ${TONE.error.border}`,
        background: TONE.error.bg,
        borderRadius: 6,
        padding: '6px 8px',
      },
    },
    '勾选即授权微信端使用这些工具。写文件和执行命令会改动这台机器，请只勾你信任的。'
  )

  let list
  if (toolError) {
    list = React.createElement('small', { style: S.hint }, `读取工具清单失败：${toolError}`)
  } else if (toolLoading && all.length === 0) {
    list = React.createElement('small', { style: S.hint }, '读取工具清单中…')
  } else if (shown.length === 0) {
    list = React.createElement(
      'small',
      { style: S.hint },
      activeTab === 'third' ? '没有第三方插件提供的工具' : '没有可勾选的自带工具'
    )
  } else {
    list = React.createElement(
      'div',
      { style: { display: 'grid', gap: 2, maxHeight: LIST_MAX_HEIGHT, overflowY: 'auto', paddingRight: 4 } },
      shown.map((tool) => renderRow(React, tool, selected, onToggle))
    )
  }

  // 提示放在列表之后：先让人扫到有哪些工具，读完再看「勾选即授权」这句。
  // 放在列表上方只会把可视区域再压掉一行，而它的作用只是提醒。
  return [React.createElement('div', { key: 'tools', style: S.section }, head, tabs, list, warning)]
}
