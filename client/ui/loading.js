/**
 * 保存中的页面级 loading。
 *
 * 保存要落配置、建目录、写人格文件、建会话，本地也可能要几秒；没有明显反馈时
 * 用户会以为没点上而连点，重复提交会重复建人格、重复建会话。所以保存期间
 * 顶部有一条滑动的进度条，按钮也换成「保存中…」且禁用。
 */
import { S } from '../theme.js'

const STYLE_ID = 'dsh-wechat-gateway-loading'
const KEYFRAMES = '@keyframes dsh-wg-indeterminate{0%{transform:translateX(-100%)}100%{transform:translateX(400%)}}'

/** 注入一次关键帧样式（宿主允许插件挂 <style>）。 */
function ensureStyle() {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ID)) return
  const el = document.createElement('style')
  el.id = STYLE_ID
  el.textContent = KEYFRAMES
  document.head.append(el)
}

/** 不定长进度条：宽度 25%，从左滑到右，循环。 */
export function renderProgress(React) {
  ensureStyle()
  return React.createElement(
    'div',
    {
      style: { height: 3, borderRadius: 3, overflow: 'hidden', background: 'var(--border-color, #e5e5e5)' },
      role: 'progressbar',
      'aria-label': '正在保存',
    },
    React.createElement('div', {
      style: {
        width: '25%',
        height: '100%',
        background: S.btnPrimary.border.replace('1px solid ', ''),
        animation: 'dsh-wg-indeterminate 1.1s ease-in-out infinite',
      },
    })
  )
}
