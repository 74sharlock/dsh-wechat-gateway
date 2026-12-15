/**
 * 表单与提示的基础组件。
 *
 * 都要 React 才能建元素，而 React 只能由宿主的加载器提供，所以这里用工厂：
 * 入口拿到 require('react') 后传进来，组件便固定用这个 React 实例。
 */
import { S, TONE } from '../theme.js'

/**
 * 同一份 React 实例只构造一次组件。
 *
 * 每次渲染都新建组件函数会让 React 认为类型变了，从而整棵子树卸载重建——
 * 输入框会在每次按键后丢焦点。用 WeakMap 缓存即可避免。
 */
const cache = new WeakMap()

export function makeAtoms(React) {
  const cached = cache.get(React)
  if (cached) return cached
  /** 左标签右控件的行式表单字段。 */
  function Field(props) {
    return React.createElement(
      'label',
      { style: S.row },
      React.createElement(
        'span',
        { style: S.labelWrap },
        React.createElement('span', { style: S.labelText }, props.label),
        props.hint ? React.createElement('small', { style: S.hint }, props.hint) : null
      ),
      props.children
    )
  }

  /** 右侧勾选框的开关行，可选右上角小标签。 */
  function Toggle(props) {
    return React.createElement(
      'label',
      { style: S.row },
      React.createElement(
        'span',
        { style: S.labelWrap },
        React.createElement(
          'span',
          { style: S.labelText },
          props.label,
          props.tag ? React.createElement('span', { style: { ...S.chip, marginLeft: 8 } }, props.tag) : null
        ),
        props.hint ? React.createElement('small', { style: S.hint }, props.hint) : null
      ),
      React.createElement('input', {
        type: 'checkbox',
        checked: Boolean(props.value),
        onChange: (event) => props.onChange(event.target.checked),
      })
    )
  }

  /**
   * 状态提示条。tone 决定颜色：error 红、success 绿、warn 黄。
   * 为什么不用一行灰色小字：保存失败和保存成功长得一样，等于没有反馈。
   */
  function Notice(props) {
    const tone = TONE[props.tone] || TONE.success
    return React.createElement(
      'div',
      {
        style: {
          margin: '10px 0 0',
          padding: '10px 12px',
          borderRadius: 6,
          background: tone.bg,
          border: '1px solid ' + tone.border,
          color: tone.fg,
          fontWeight: 600,
          fontSize: 13,
          lineHeight: 1.6,
        },
      },
      props.children
    )
  }

  /** 弹层外壳：点遮罩关闭。 */
  function Dialog(props) {
    return React.createElement(
      'div',
      {
        style: S.overlay,
        onClick: (event) => {
          if (event.target === event.currentTarget) props.onClose()
        },
      },
      React.createElement('div', { style: { ...S.dialog, ...(props.style || {}) } }, props.children)
    )
  }

  const atoms = { Field, Toggle, Notice, Dialog }
  cache.set(React, atoms)
  return atoms
}
