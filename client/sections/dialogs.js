/** 弹层：目录浏览、扫码绑定、删除 bot 说明。 */
import { S, TONE } from '../theme.js'
import { makeAtoms } from '../ui/atoms.js'

export function renderDeleteDialog(React, props) {
  const { Dialog, Notice } = makeAtoms(React)
  const { open, info, loading, error, onClose, onOpenDirectory } = props
  if (!open) return null
  const dataDir = info && info.dataDir ? info.dataDir : ''
  const missing = Boolean(info && info.dataDirExists === false)
  return React.createElement(
    Dialog,
    { onClose, style: { width: 'min(660px, 94vw)', maxHeight: '84vh', overflow: 'auto', padding: 20, gap: 14 } },
    React.createElement('strong', { style: { fontSize: 15 } }, '删除 bot'),
    error ? React.createElement(Notice, { tone: 'error' }, error) : null,
    // ① 数据目录：说明 + 路径 + 打开按钮
    React.createElement(
      'div',
      { style: { border: '1px solid var(--border-color, #e5e5e5)', borderRadius: 10, padding: '12px 14px', display: 'grid', gap: 8 } },
      React.createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        React.createElement('span', { style: { fontWeight: 600 } }, '删除 bot：删掉这个目录'),
        missing ? React.createElement('span', { style: { ...S.chip, color: TONE.warn.fg } }, '暂未找到') : null,
        React.createElement(
          'button',
          { type: 'button', style: { ...S.btn, marginLeft: 'auto', padding: '4px 12px', fontSize: 12 }, onClick: () => onOpenDirectory('data'), disabled: missing },
          '打开目录'
        )
      ),
      loading
        ? React.createElement('div', { style: { ...S.hint, opacity: 0.7 } }, '读取路径…')
        : React.createElement(
            'div',
            {
              style: {
                fontFamily: 'ui-monospace, monospace',
                fontSize: 12,
                lineHeight: 1.6,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'rgba(127,127,127,0.08)',
                wordBreak: 'break-all',
                userSelect: 'text',
              },
            },
            dataDir || '（未知）'
          )
    ),
    // ② 对话记录：只说结论，不教步骤
    React.createElement(
      'div',
      { style: { border: '1px solid var(--border-color, #e5e5e5)', borderRadius: 10, padding: '12px 14px', display: 'grid', gap: 6 } },
      React.createElement('span', { style: { fontWeight: 600 } }, '对话记录：归档会话即可')
    ),
    React.createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'flex-end' } },
      React.createElement('button', { type: 'button', style: S.btnPrimary, onClick: onClose }, '知道了')
    )
  )
}

export function renderQrDialog(React, props) {
  const { Dialog } = makeAtoms(React)
  const { qr, setQr, onRestart } = props
  if (!qr) return null
  return React.createElement(
    Dialog,
    { onClose: () => setQr(null), style: { width: 'min(400px, 92vw)', padding: 20, justifyItems: 'center' } },
    React.createElement('strong', null, '用手机微信扫码绑定'),
    qr.image
      ? React.createElement('img', {
          src: qr.image,
          alt: '微信绑定二维码',
          style: { width: 240, height: 240, imageRendering: 'pixelated' },
        })
      : React.createElement('div', { style: { padding: 24, opacity: 0.6 } }, '二维码加载中…'),
    React.createElement(
      'div',
      { style: { fontSize: 13, textAlign: 'center', opacity: 0.75, lineHeight: 1.6 } },
      qr.message || '请用手机微信扫码'
    ),
    qr.link
      ? React.createElement(
          'div',
          { style: { fontSize: 12, opacity: 0.55, wordBreak: 'break-all', textAlign: 'center' } },
          '扫不了？在手机上打开：' + qr.link
        )
      : null,
    React.createElement(
      'div',
      { style: { display: 'flex', gap: 8 } },
      qr.status === 'expired'
        ? React.createElement('button', { type: 'button', style: S.btnPrimary, onClick: onRestart }, '重新生成')
        : null,
      React.createElement(
        'button',
        { type: 'button', style: S.btn, onClick: () => setQr(null) },
        qr.status === 'confirmed' ? '完成' : '取消'
      )
    )
  )
}
