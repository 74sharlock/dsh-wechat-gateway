/**
 * bot 工具清单的数据源：进卡片时拉一次，用户点「重新读取」时再拉。
 *
 * 清单来自宿主运行时（用户装了什么插件就会多出什么工具），所以不能写死在客户端。
 */
import { api } from '../api.js'

export function useTools(env) {
  const { React } = env
  const { useCallback, useEffect, useState } = React
  const [tools, setTools] = useState({ tools: [], selected: [], defaults: [], botActive: false })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await api('/tools', { cache: 'no-store' })
      setTools({
        tools: Array.isArray(data && data.tools) ? data.tools : [],
        selected: Array.isArray(data && data.selected) ? data.selected : [],
        defaults: Array.isArray(data && data.defaults) ? data.defaults : [],
        botActive: Boolean(data && data.botActive),
      })
    } catch (err) {
      setError(String(err && err.message ? err.message : err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return { tools, loading, error, load }
}
