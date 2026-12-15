/**
 * 「如何删除 bot」用的数据：目录清单 + 打开目录动作。
 *
 * 每次打开弹框才拉一次，不常驻轮询——路径只在建 bot / 换目录后才变。
 */
import { api } from '../api.js'

export function useDeleteInfo(env) {
  const { React } = env
  const { useCallback, useState } = React
  const [info, setInfo] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setInfo(await api('/delete-info', { cache: 'no-store' }))
    } catch (err) {
      setError(String(err && err.message ? err.message : err))
    } finally {
      setLoading(false)
    }
  }, [])

  /** 让宿主打开目标目录（只允许 data / session 两个目标）。 */
  const openDirectory = async (target) => {
    try {
      await api('/open-directory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target }),
      })
    } catch (err) {
      setError(String(err && err.message ? err.message : err))
    }
  }

  return { info, loading, error, load, openDirectory }
}
