/**
 * 客户端 bundle 的入口：向宿主加载器注册一个 factory 形式的 CJS 模块。
 *
 * 两条硬约束：
 * 1. 宿主只加载一个文件，所以源码分文件、由 scripts/build-client.mjs 打包成 lib/client.js；
 * 2. 这个 factory 不在 Node 的 CJS 环境里跑，module/exports 必须自己定义，
 *    漏了它服务端预执行会报 module is not defined，整个 web boot 起不来。
 */
import { registerSettings } from './register.js'

window.__ModuleLoader__.load({
  id: 'dsh-wechat-gateway',
  factory: (require) => {
    const module = { exports: {} }
    registerSettings({ React: require('react'), module })
    return module.exports
  },
})
