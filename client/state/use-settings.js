/**
 * 配置数据与通用 UI 状态：字段值、状态接口、提示文案。
 *
 * 所有会跨区块共享的东西都放在这里，其它 hook 通过返回值取用，
 * 避免每个区块各自 fetch 一份、各自报错。
 */
import { api } from '../api.js'

export function useSettings(env) {
  const { React } = env
  const { useCallback, useEffect, useState } = React

  const [config, setConfig] = useState(null)
  const [status, setStatus] = useState(null)
  const [sessions, setSessions] = useState([])
  const [modelGroups, setModelGroups] = useState([])
  // 默认路径（服务端算好的绝对路径，直接展示给用户，别让人猜 profile 目录在哪）
  const [defaults, setDefaults] = useState({ botDir: '' })
  const [persona, setPersona] = useState('')
  const [personaPath, setPersonaPath] = useState('')
  const [botOpen, setBotOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 顶部提示：tone 决定颜色（success / error / warn），null 表示不显示
  const [notice, setNotice] = useState(null)
  // 保存被前置链拦下、正在等用户补缺口：补上后自动续存
  const [pendingSave, setPendingSave] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const [cfg, st, ss, ps, md] = await Promise.all([
        api('/config', { cache: 'no-store' }),
        api('/status', { cache: 'no-store' }).catch(() => null),
        api('/sessions', { cache: 'no-store' }).catch(() => ({ sessions: [] })),
        api('/persona', { cache: 'no-store' }).catch(() => ({ content: '' })),
        api('/models', { cache: 'no-store' }).catch(() => ({ providers: [] })),
      ])
      const next = cfg.config || {}
      // botName 为空时用「当前生效的名字」补一次，只在加载时补：
      // 输入框本身绝不回填，否则用户删到空字符串会被立刻填回去、永远删不掉。
      if (!next.botName && st && st.bot && st.bot.name) {
        next.botName = st.bot.name
      }
      setConfig(next)
      setStatus(st)
      setSessions((ss && ss.sessions) || [])
      // 服务端读不到人格（比如还没填 bot 名字）时，不要把用户正在编辑的正文清空 ——
      // 保存一次就看到自己写的东西消失，比不保存更难受。
      setPersona((prev) => {
        const incoming = (ps && ps.content) || ''
        if (incoming.trim().length > 0) return incoming
        return typeof prev === 'string' ? prev : ''
      })
      setPersonaPath((ps && ps.path) || '')
      setModelGroups(((md && md.providers) || []).filter((g) => g && g.models && g.models.length > 0))
      setDefaults({
        // 只存「纯默认值」，不存当前生效目录 —— 否则会把用户自己的路径当默认值展示
        botDir: cfg.botDirDefault || '',
      })
      setBotOpen(next.chatEnabled !== false)
      setNotice(null)
    } catch (err) {
      setError(String(err && err.message ? err.message : err))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const patch = (key, value) => setConfig((prev) => ({ ...prev, [key]: value }))

  /** 勾选/取消一个可派活会话：通讯录存的是「显示名 → 会话 id」。 */
  const toggleSession = (id) => {
    const contacts = { ...(config.contacts || {}) }
    const matched = Object.entries(contacts).filter(([, value]) => String(value) === id)
    if (matched.length > 0) {
      // 同一个会话可能挂了多个显示名：取消时全摘掉，否则勾选框会一直显示已选
      for (const [name] of matched) delete contacts[name]
    } else {
      const row = sessions.find((s) => s.id === id)
      const alias = row && Array.isArray(row.aliases) && row.aliases.length > 0 ? row.aliases[0] : ''
      contacts[alias || (row && row.title) || id] = id
    }
    patch('contacts', contacts)
  }

  /** 是否已绑定微信：决定保存时是否先弹扫码。 */
  const wechatBound = Boolean(status && status.wechat && status.wechat.configured)

  return {
    config,
    setConfig,
    patch,
    status,
    setStatus,
    sessions,
    modelGroups,
    defaults,
    persona,
    setPersona,
    personaPath,
    botOpen,
    setBotOpen,
    busy,
    setBusy,
    error,
    notice,
    setNotice,
    pendingSave,
    setPendingSave,
    load,
    toggleSession,
    wechatBound,
  }
}
