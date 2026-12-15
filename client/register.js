/** 挂到宿主的哪些插槽上，以及注入哪些服务。 */
import { createConfigCard } from './page.js'

export const CLIENT_NAME = 'dsh-wechat-gateway-client'

/** 卡片可以挂的三个插槽：插件列表里的配置区、设置页的标签页与单项。 */
const SLOTS = ['plugins.bundle.config', 'settings.plugins.tab', 'settings.plugin.item']

export function registerSettings({ React, module }) {
  const ConfigCard = createConfigCard(React)

  function apply(ctx) {

    const registerCard = (slot) => () => {
      try {
        ctx.slots.register(
          {
            name: slot,
            key: 'dsh-wechat-gateway',
            id: 'dsh-wechat-gateway',
            order: 30,
            label: () => '微信网关',


          },
          ConfigCard
        )
      } catch (error) {
        console.error('[dsh-wechat-gateway] 注册配置卡片失败:', slot, error)
      }
    }

    for (const slot of SLOTS) {
      try {
        ctx.slots.inject(slot, registerCard(slot))
      } catch (error) {
        console.error('[dsh-wechat-gateway] 注入 slot 失败:', slot, error)
      }
    }
  }

  module.exports = { name: CLIENT_NAME, inject: ['slots'], apply }
}
