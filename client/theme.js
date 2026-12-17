/**
 * 配置卡片的全部内联样式。
 *
 * 颜色统一走 DSH 的 CSS 变量（--border-color / --surface-color / --accent-color），
 * 宿主换主题时跟着变；三组状态色是固定的语义色，不跟主题走，否则在深色背景上
 * 会失去「红=错、绿=成」的直觉。
 */

/** 语义色：错误红、成功绿、警告黄。 */
export const TONE = {
  error: { fg: '#dc2626', bg: 'rgba(220, 38, 38, 0.12)', border: 'rgba(220, 38, 38, 0.45)' },
  success: { fg: '#2f9e44', bg: 'rgba(47, 158, 68, 0.12)', border: 'rgba(47, 158, 68, 0.45)' },
  warn: { fg: '#b8860b', bg: 'rgba(230, 170, 20, 0.14)', border: 'rgba(230, 170, 20, 0.45)' },
}

export const S = {
  card: {
    border: '1px solid var(--border-color, #d8d8d8)',
    borderRadius: 12,
    padding: 18,
    background: 'var(--surface-color, transparent)',
    display: 'grid',
    // 单列轨道允许被压缩（默认 minmax(auto,1fr) 会被子元素最小内容撑住），
    // 否则面板一窄就整块横向溢出，行内的换行也不会触发
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: 16,
  },
  section: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 },
  sectionTitle: { fontSize: 12, letterSpacing: 1, opacity: 0.55, textTransform: 'uppercase', marginTop: 4 },
  // flexWrap：窄面板下让控件换到下一行，而不是把按钮压成竖排文字
  row: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 20, flexWrap: 'wrap' },
  labelWrap: { display: 'grid', gap: 3, maxWidth: 460 },
  labelText: { fontWeight: 600 },
  // pre-line：让 hint 里的换行真的换行（多行说明挤成一行会看不清）
  hint: { opacity: 0.62, fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-line' },
  input: {
    minWidth: 240,
    padding: '6px 10px',
    borderRadius: 8,
    border: '1px solid var(--border-color, #d8d8d8)',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
  },
  area: {
    width: '100%',
    maxWidth: '100%',
    // 只允许垂直拖动：横向锁死 100%，否则用户一拖就超出整个面板
    resize: 'vertical',
    minHeight: 150,
    padding: 10,
    borderRadius: 8,
    border: '1px solid var(--border-color, #d8d8d8)',
    background: 'transparent',
    color: 'inherit',
    fontFamily: 'ui-monospace, monospace',
    fontSize: 12,
    lineHeight: 1.6,
    boxSizing: 'border-box',
  },
  btn: {
    padding: '6px 16px',
    borderRadius: 8,
    border: '1px solid var(--border-color, #d8d8d8)',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
    // 按钮文字不许折行、不许被同级元素挤扁：中文一折行就变成竖排几个字
    whiteSpace: 'nowrap',
    flexShrink: 0,
  },
  btnPrimary: {
    padding: '6px 20px',
    borderRadius: 8,
    border: '1px solid var(--accent-color, #4c6ef5)',
    background: 'var(--accent-color, #4c6ef5)',
    color: '#fff',
    cursor: 'pointer',
    font: 'inherit',
    whiteSpace: 'nowrap',
    flexShrink: 0,
  },
  badgeOk: { color: '#2f9e44' },
  badgeBad: { color: '#e03131' },
  chip: {
    display: 'inline-block',
    padding: '1px 7px',
    borderRadius: 999,
    fontSize: 11,
    border: '1px solid var(--border-color, #d8d8d8)',
    opacity: 0.8,
  },
  sessionList: {
    maxHeight: 320,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    border: '1px solid var(--border-color, #d8d8d8)',
    borderRadius: 8,
    padding: '4px 10px',
  },
  sessionRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 13 },
  aliasName: { fontWeight: 600 },
  mono: { fontFamily: 'ui-monospace, monospace', fontSize: 11, opacity: 0.5 },
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.35)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
  },
  dialog: {
    background: 'var(--surface-color, #fff)',
    border: '1px solid var(--border-color, #d8d8d8)',
    borderRadius: 12,
    padding: 16,
    display: 'grid',
    gap: 10,
    // 宽度按含内边距计算，否则 min(760px) 会被 padding 撑到 800+
    boxSizing: 'border-box',
    boxShadow: '0 12px 40px rgba(0,0,0,0.2)',
  },
}
