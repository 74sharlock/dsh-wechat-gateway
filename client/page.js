/**
 * 配置卡片的组装层：只负责把状态、动作与各区块拼起来，不写具体逻辑。
 *
 * 区块顺序即用户的操作顺序：渠道（先绑微信）→ bot（再选目录、填名字）→ 保存。
 */
import { S, TONE } from './theme.js'
import { makeAtoms } from './ui/atoms.js'
import { useSettings } from './state/use-settings.js'
import { useSubmit } from './state/use-submit.js'
import { renderStatusBar } from './sections/status-bar.js'
import { renderChannel } from './sections/channel.js'
import { renderContacts } from './sections/contacts.js'
import { renderBotHeader } from './sections/bot-header.js'
import { renderBotBasic } from './sections/bot-basic.js'
import { renderBotAdvanced } from './sections/bot-advanced.js'
import { renderQrDialog, renderDeleteDialog } from './sections/dialogs.js'
import { renderProgress } from './ui/loading.js'
import { useDeleteInfo } from './state/use-delete-info.js'
import { useTools } from './state/use-tools.js'
import { renderBotTools } from './sections/bot-tools.js'

export function createConfigCard(React) {
  return function ConfigCard(props) {
    const env = { React }
    const settings = useSettings(env)
    const deleteHelp = useDeleteInfo(env)
    const toolData = useTools(env)
    const [deleteHelpOpen, setDeleteHelpOpen] = React.useState(false)
    const [toolTab, setToolTab] = React.useState('builtin')

    const submit = useSubmit(env, settings)

    const {
      config,
      status,
      sessions,
      modelGroups,
      persona,
      setPersona,
      personaPath,
      botOpen,
      setBotOpen,
      busy,
      error,
      notice,
      load,
      patch,
      toggleSession,
      wechatBound,
    } = settings

    if (error) {
      return React.createElement(
        'div',
        { style: S.card },
        React.createElement('div', { style: S.badgeBad }, '读取配置失败：' + error),
        React.createElement('div', null, React.createElement('button', { type: 'button', style: S.btn, onClick: load }, '重试'))
      )
    }
    if (!config) {
      return React.createElement('div', { style: { opacity: 0.7 } }, '读取配置中…')
    }

    const { Notice } = makeAtoms(React)
    const wechat = (status && status.wechat) || {}
    const bot = (status && status.bot) || {}
    const enabled = config.chatEnabled !== false
    // 名字缺失只做提示不拦保存：还没有 bot 时目录刚选好就该能存下去，
    // 建人格是下一步（在微信里发 @createBot）。
    const nameMissing =
      enabled && String(config.botName || '').trim() === '' && String(bot.name || '').trim() === ''

    const botBody = !botOpen
      ? null
      : React.createElement(
          'div',
          { style: { ...S.section, paddingLeft: 14, borderLeft: '2px solid var(--border-color, #eee)' } },
          ...renderBotBasic(React, {
            config,
            patch,
            persona,
            setPersona,
            personaPath,
            modelGroups,
            nameMissing,
          }),
          ...renderBotAdvanced(React, {
            config,
            patch,
            // 通讯录就是「找某某」派活的名单，派活能力本身没有开关，所以直接显示
            afterDispatch: renderContacts(React, { config, sessions, toggleSession }),
          }),
          ...renderBotTools(React, {
            config,
            patch,
            toolData: toolData.tools,
            toolLoading: toolData.loading,
            toolError: toolData.error,
            onReload: toolData.load,
            tab: toolTab,
            setTab: setToolTab,
          })
        )

    const actions = React.createElement(
      'div',
      { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
      // 保存中按钮既换文案又置灰：写文件、建会话要几秒，光置灰不够明确
      React.createElement('button', { type: 'button', style: S.btnPrimary, onClick: submit.save, disabled: busy }, busy ? '保存中…' : '保存配置'),
      React.createElement('button', { type: 'button', style: S.btn, onClick: load, disabled: busy }, '重新读取')
    )

    return React.createElement(
      'div',
      { style: S.card },
      renderStatusBar(React, { wechat, bot, busy, onRefresh: load }),
      busy ? renderProgress(React) : null,
      renderChannel(React, { wechatBound, busy, onStartQrBind: submit.startQrBind }),
      renderBotHeader(React, {
        config,
        botOpen,
        setBotOpen,
        patch,
        onOpenDeleteHelp: () => {
          setDeleteHelpOpen(true)
          void deleteHelp.load()
        },
      }),
      botBody,
      actions,
      notice && notice.text ? React.createElement(Notice, { tone: notice.tone }, notice.text) : null,
      renderQrDialog(React, { qr: submit.qr, setQr: submit.setQr, onRestart: submit.startQrBind }),
      renderDeleteDialog(React, {
        open: deleteHelpOpen,
        info: deleteHelp.info,
        loading: deleteHelp.loading,
        error: deleteHelp.error,
        onClose: () => setDeleteHelpOpen(false),
        onOpenDirectory: deleteHelp.openDirectory,
      })
    )
  }
}
