# dsh-wechat-gateway

deadline 就快到了，输出还差最后一步，需要盯着结果，但是你憋不住了要上厕所？？

**别急，dsh-wechat-gateway 来帮你！**

随时随地，通过微信来发布任务、读取输出！
嫌弃打字太慢？语音也没问题！包你尽情释放压力~

更有人格定制化、能力定制化、自带记忆系统的 bot 随时随地陪你聊天解闷、帮你排忧解难！

## 它能做到什么

- **手机上下任务**：微信里发一句（支持语音输入），DSH 跑完把结果发回微信
- **多会话都能派**：`@ls` 看看有哪些会话，`@N 任务` 把活投给第 N 个，排队执行
- **带人格的聊天 bot**：开一个自己的 bot，人格、记忆都能配，像跟人聊天一样
- **工具你来定**：界面里勾哪些工具 bot 才能用，默认只读；写文件、执行命令默认不勾
- **记得住事**：总记忆每轮注入，聊得久也不金鱼
- **能派活给别的会话**：通讯录里的会话，bot 可以帮你把任务转过去

## 安装

```bash
dsh plugin --profile web add dsh-wechat-gateway
```

本地开发时用 `link:` 指到源码目录：

```bash
dsh plugin --profile web add link:/path/to/dsh-wechat-gateway
```

装完重启一次 DSH，插件才会加载。

## 快速开始

1. 打开「设置 → 插件 → 微信网关」；
2. 勾选「启用聊天 Bot」，填一个名字（这个名字只用于每轮告诉 bot「你叫什么」，与人格正文无关）；
3. 点保存：没绑过微信会先弹二维码，用手机微信扫码；
4. 保存完成后会自动创建一个 DSH 会话作为 bot，人格文件同时建好；
5. 在微信里直接说话，bot 就会回。

## 微信里能用的命令

常用几条：

| 命令 | 作用 |
|---|---|
| `@help` | 命令总览 |
| `@ls` | 列出当前活着的会话与序号 |
| `@N 任务` | 把任务投给第 N 个会话，排队执行，跑完把最后一条回复发回微信 |
| `@createBot` | 创建 bot（已存在时会提示去插件配置里改人格；重建见「删除 bot」一节） |

不带 `@` 的消息是纯聊天，直接投给 bot。

**要连发好几条（文字、图片、语音一起）给同一个目标**：`@N /c`（或 `/c` 给 bot）开始收集 → 连着发 → `/s` 一次性发出，`/x` 取消。长写法 `/collect`、`@send`、`@cancel` 也认。

**全部命令（状态、模型、effort、内置命令、串起来用）看这里：[命令大全](https://github.com/74sharlock/dsh-wechat-gateway/blob/master/COMMANDS.md)**

## 数据放在哪

固定一个目录，与插件包分开，卸载或删除插件目录都不会带走你的数据：

```
<DSH_HOME>/dsh-wechat-gateway-bots/wechat/
├─ bot.json         当前 bot 的会话 id
├─ personas/        人格文件，文件名是会话 id
├─ memory/          记忆碎片
├─ MEMORY.md        总记忆，开启记忆后每轮注入
└─ inbox/           收到的图片、语音存档
```

微信登录凭据另存于 profile 目录下的 `wechat.json`。

## 配置项

| 字段 | 说明 |
|---|---|
| `chatEnabled` | 总开关。关掉后只有命令模式，没有聊天 bot |
| `botName` | 每轮注入给 bot 的名字 |
| `chatProvider` / `chatModel` | 留空则用默认模型；也可以指定别的 |
| `chatReasoningEffort` | 思考等级，默认 low |
| `botTools` | bot 可用的宿主工具，界面里勾选；留空 = 默认只勾自带只读工具 |
| `botMemory` | 是否注入总记忆（关掉更省钱，但 bot 不记事） |
| `botMemoryMode` | 记忆注入方式 |
| `botSegments` | 回复分段条数上限 |
| `userLabel` | 提示词里对使用者的称呼 |
| `contacts` | 通讯录：显示名 → 会话，用于「找某某」派活 |
| `botAllowDispatch` | 是否允许 bot 把任务派给通讯录里的其它会话 |

## bot 能用的工具

配置界面的「bot 能用的工具」列出这台 DSH 当前可用的工具，勾哪些 bot 就能用哪些：

- **DeepSeek Harness 自带**：默认勾选其中只读的那些（搜索、读文件一类）；写文件、执行命令的默认不勾。
- **第三方**：其它插件注册的工具，默认一个都不勾。

没勾的工具不会出现在 bot 的工具列表里。bot 自己的工具（发消息、记忆、发图）恒在，不出现在勾选列表里。

清单按当前宿主实时读取——装了新插件、`/tools` 重新读取一下就出现。勾选保存后，下一条微信消息生效。

## 删除 bot

删掉数据目录 `<DSH_HOME>/dsh-wechat-gateway-bots/wechat/` 即可。对话记录在 DSH 会话列表里，右键「归档」收起；想让记录彻底消失，需要一并删掉会话存储目录。

配置界面「聊天 Bot」标题行右侧的「如何删除 bot？」里有当前数据的实际路径和「打开目录」按钮。

## 常见问题

**发送失败，报 `ret=-2 errmsg=prepare failed`**
微信接口侧限流。触发后服务端进入冷却，冷却期内所有出站消息都会失败，连纯文字也发不出。不要连续重试、不要重新扫码或重启，停一到两分钟通常会自己恢复；长时间不恢复就换别的渠道。

**发的图片 bot 看不到**
当前模型不接受图片输入时会这样。换一个支持图片输入的模型，或直接用文字描述。

**bot 不回话**
先看 `@ls` 有没有这个会话、`@help` 有没有响应。如果命令能回而聊天不回，多半是模型或人格配置的问题。

## 开发

```bash
npm install          # 装依赖
npm run build        # 编译 host 端 + 打包客户端
npm run build:client # 只重新打包客户端
```

- host 端是 TypeScript，产物在 `lib/`，DSH 只加载编译后的 JS，改完必须重新编译；
- 客户端是手写源码，由 esbuild 打成单个 `lib/client.js`，构建脚本会检查每个源文件的行数上限；
- `lib/` 不进版本库，发布前由 `prepublishOnly` 自动重建。

## License

MIT

---

需要为 bot 定制更强大的人格？请参考：[dsh-soul-shaper](https://github.com/74sharlock/dsh-soul-shaper)
