/**
 * 后端接口封装。
 *
 * 宿主把插件 HTTP 接口挂在固定前缀下，前端所有请求都走这里，好处是错误处理只有一份：
 * 非 2xx 时把后端给的 error 文案读出来，而不是只抛一个状态码让用户看不懂。
 */

export const API_BASE = '/plugins/wechat-gateway'

/** 通用请求：非 2xx 也把后端 error 读出来（不能只显示状态码）。 */
export function api(path, options) {
  return fetch(API_BASE + path, options).then(async (response) => {
    let data = null
    try {
      data = await response.json()
    } catch (error) {
      data = null
    }
    if (!response.ok) {
      const detail = data && data.error ? data.error : '(响应体为空)'
      throw new Error('HTTP ' + response.status + '：' + detail)
    }
    return data
  })
}
