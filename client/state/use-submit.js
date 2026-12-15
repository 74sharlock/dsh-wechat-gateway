/**
 * 扫码绑定 + 保存。
 *
 * 两者放在一起是因为它们互相调用：保存发现缺微信会弹扫码、缺目录会开目录选择器，
 * 补上之后要接着把那次保存做完。拆到两个文件就要靠外部回传，反而更难读。
 */
import { api } from '../api.js'
import { nextGate } from '../flow/save-gate.js'

export function useSubmit(env, settings) {
  const { React } = env
  const { useEffect, useState } = React
  const {
    config,
    persona,
    load,
    setBusy,
    setNotice,
    wechatBound,
    pendingSave,
    setPendingSave,
  } = settings

  // 扫码弹层：null = 关闭
  const [qr, setQr] = useState(null)
  // 因「保存」被拦而弹出的扫码框：绑定成功后自动继续保存
  const [resumeSaveAfterBind, setResumeSaveAfterBind] = useState(false)

  /** 打开扫码绑定：取二维码并显示弹层。 */
  const startQrBind = async () => {
    setBusy(true)
    setNotice({ tone: 'warn', text: '正在获取二维码…' })
    try {
      const data = await api('/login-qr', { method: 'POST' })
      setQr({ qrcode: data.qrcode, link: data.link, image: data.image, status: 'wait', message: '请用手机微信扫码' })
      setNotice(null)
    } catch (err) {
      setNotice({ tone: 'error', text: '获取二维码失败：' + String(err && err.message ? err.message : err) })
    } finally {
      setBusy(false)
    }
  }

  /** 真正写入：先落配置，再建人格（顺序不能反，见下方注释）。 */
  const runSave = async () => {
    setBusy(true)
    setNotice({ tone: 'warn', text: '保存中…' })
    try {
      const result = await api('/config', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(config),
      })

      // 建人格必须在配置落盘之后：人格文件要写进「本次选定的工作目录」，
      // 而服务端是从保存后的配置里取目录的。顺序反了就会写进默认目录。
      const name = String((result && result.config && result.config.botName) || config.botName || '').trim()
      const personaText = String(persona || '').trim()
      let botNote = ''
      // 填了人格却没有名字：人格文件按名字命名，没有名字就无处可写。
      // 这种情况必须明说，否则用户看到「已保存」却在目录里找不到人格。
      const personaUnsaved = name.length === 0 && personaText.length > 0
      if (name.length > 0) {
        try {
          const made = await api('/bot', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, persona }),
          })
          botNote = made && made.created ? `已创建 bot「${name}」` : `bot「${name}」已存在，人格已更新`
        } catch (err) {
          botNote = '建 bot 失败：' + String(err && err.message ? err.message : err)
        }
      }

      await load()
      const effects = (result && result.effects) || []
      const failed = effects.filter((e) => !e.ok)
      const done = effects.filter((e) => e.ok)
      // 有 detail 就用 detail（比如建出的目录路径），只有步骤名而没说明时才退回「xx完成」
      const summary = done.map((e) => (e.detail ? e.step + '：' + e.detail : e.step + '完成'))
      if (botNote) summary.push(botNote)
      if (failed.length > 0) {
        setNotice({
          tone: 'error',
          text:
            '已保存，但有步骤失败：' +
            failed.map((e) => e.step + '（' + (e.detail || '未知原因') + '）').join('；'),
        })
      } else if (personaUnsaved) {
        setNotice({
          tone: 'error',
          text: '配置已保存，但人格没有保存：你填了人格文本，却没有填 bot 名字（人格按名字存文件）。把 bot 名字填上再保存一次即可。',
        })
      } else if (summary.length > 0) {
        setNotice({ tone: 'success', text: '已保存 · ' + summary.join(' · ') })
      } else {
        setNotice({ tone: 'success', text: '已保存' })
      }
    } catch (err) {
      setNotice({ tone: 'error', text: '保存失败：' + String(err && err.message ? err.message : err) })
    } finally {
      setBusy(false)
    }
  }

  /** 保存入口：微信没绑就先弹扫码，绑完由下面的 effect 续存。 */
  const save = async () => {
    const gate = nextGate({ wechatBound })
    if (gate) {
      setNotice({ tone: 'warn', text: gate.text })
      setResumeSaveAfterBind(true)
      void startQrBind()
      return
    }
    await runSave()
  }

  // 二维码扫完后自动续存：依赖带上 wechatBound，绑定成功就再判定一次。
  useEffect(() => {
    if (!pendingSave) return
    if (nextGate({ wechatBound })) return
    setPendingSave(false)
    void runSave()
  }, [pendingSave, wechatBound])

  // 弹层打开后循环查询状态；接口本身是长轮询，扫了才会返回
  useEffect(() => {
    if (!qr || !qr.qrcode) return undefined
    let cancelled = false
    const poll = async () => {
      while (!cancelled) {
        try {
          const result = await api('/login-status?qrcode=' + encodeURIComponent(qr.qrcode), { cache: 'no-store' })
          if (cancelled) return
          if (result.status === 'confirmed') {
            setQr((prev) =>
              prev
                ? {
                    ...prev,
                    status: 'confirmed',
                    message: result.rebindOk
                      ? '绑定成功，通道已切换'
                      : '绑定成功，但通道切换失败：' + (result.rebindError || '未知原因'),
                  }
                : prev
            )
            await load()
            // 这次扫码若是「点保存被拦」触发的，交给续存 effect 接着做，
            // 不在这个闭包里直接调 save（闭包里的 wechatBound 还是旧值）
            if (resumeSaveAfterBind) {
              setResumeSaveAfterBind(false)
              setPendingSave(true)
            }
            return
          }
          setQr((prev) =>
            prev ? { ...prev, status: result.status || 'wait', message: result.message || prev.message } : prev
          )
          if (result.status === 'expired') return
        } catch {
          // 单次查询失败不算错，下一轮继续
        }
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
    }
    void poll()
    return () => {
      cancelled = true
    }
  }, [qr && qr.qrcode, load])

  return { qr, setQr, startQrBind, save }
}
