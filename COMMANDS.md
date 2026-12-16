# dsh-wechat-gateway 命令大全

全部命令都在微信里发。先记住几种去向：

| 你发什么 | 去哪 |
|---|---|
| 不带 `@` 直接说话 | 跟聊天 bot 聊（需要先在配置里启用并建好 bot） |
| `@N 任务` | 把任务投给第 N 个会话，队列执行，跑完把最后一条回复发回微信 |
| `@N /命令` | 对第 N 个会话执行命令（不往会话里塞任务） |
| `@ls` / `@help` / `@createBot` | 网关自己的命令 |

`N` 是 `@ls` 列出的序号；也可以用 `@s1` 或完整 session id 代替 `@1`。

## 网关命令

| 命令 | 作用 |
|---|---|
| `@help` | 命令总览（也可发 `@?`、`/help`） |
| `@ls` | 列出当前活跃的会话与序号（按工作区分组，名称是会话标题） |
| `@createBot` | 创建聊天 bot（先发这个，再回 `Y` 确认，5 分钟内有效） |

`@createBot` 需要在插件配置里勾了「启用聊天 Bot」才能用。bot 已存在时会提示你到配置里改人格；重建见 README 的「删除 bot」。

## 对某个会话的命令：`@N /命令`

| 命令 | 作用 |
|---|---|
| `/status` | 会话状态：空闲/运行中、当前模型、工作区、事件数、最后事件与最后回复时间 |
| `/last` | 最后一条回复（也可写 `/last-reply`、`/reply`） |
| `/model` | 列出可用模型，每行一个 `/model.provider.模型ID` 的写法 |
| `/model.provider.模型ID` | 切换模型；只写模型 ID 也行（自动在所有 provider 里找，重名会列候选） |
| `/effort` | 查看当前 effort |
| `/effort.max`、`/effort.high`、`/effort.low`、`/effort.off`、`/effort.default` | 设置 effort；`default` = 清掉，跟随默认 |
| `/show-agent-cmd` | 列出该会话可用的 DSH 内置命令 |
| `/agent.命令名` 或 `/agent.命令名:参数` | 执行 DSH 内置命令，如 `@1 /agent.compact`；参数可以是纯文本，也可以是 JSON（取其中的 `text`/`input`/`value`） |
| `/help` | 网关命令总览 |

### 一次串多个命令

自定义命令用空格串起来，按顺序执行，结果合并回一条回复：

```
@1 /model.deepseek-official.deepseek-v4-flash /effort.high
```

消息里一旦带 `/agent.`，就只执行内置命令，同一条里的自定义命令会被忽略；可以连着写多个：

```
@1 /agent.compact /agent.xxx:参数
```

## @N 任务怎么跑

1. 把任务注入到第 N 个会话（不打断你正在做的事，排队）；
2. 立刻回一条「✅ 已收到指令，Agent 开始执行」；
3. 任务跑完，把最后一条回复发回微信（最长等 10 分钟）；
4. 没有文字回复时发一条「任务已完成（无文字回复）」。

## 老写法（兼容保留）

| 写法 | 作用 |
|---|---|
| `[DSH:session-xxx] 任务` | 指名某个会话 |
| `[DSH] 任务` | 投给默认的会话 |

## 常用例子

```
@ls
@1 帮我看一下这个报错
@1 /status
@1 /last
@1 /model
@1 /model.deepseek-official.deepseek-v4-flash
@1 /effort.high
@1 /show-agent-cmd
@1 /agent.compact
@?
```
