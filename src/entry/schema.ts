/** 插件配置的 schema 与运行时默认值。 */

import Schema from "@deepseek-ai/schemastery";









/**
 * 插件配置（DSH 插件页会把它渲染成可视化表单）。
 *
 * 设计原则）：
 *   - 代码里不许再有硬编码：路径、通讯录、称呼、模型都从这里来；
 *   - 凭证（微信 botToken 等）**不进 schema**，留在 wechat.json 里（会被写进日志/导出）；
 *   - 所有字段都有默认值，缺省时行为与改造前一致（不会因为没配就炸）。
 */
export const Config = Schema.object({
  // ── 渠道 ─────────────────────────────────────────────
  // 微信凭证固定写在 DSH profile 目录下的 wechat.json，不做配置项：
  // 让用户填路径只会填错，而且它属于内部实现细节。

  // ── 聊天 bot（可选功能）────────────────────────────────
  chatEnabled: Schema.boolean().default(true).extra("volatile", true).description("启用微信聊天 bot（关闭后只保留命令模式）"),

  botName: Schema.string()
    .description("bot 名字（决定人格文件名 personas/名字.md 和新对话的标题）")
    .default("")
    .extra("volatile", true),


  chatProvider: Schema.string()
    .default("")
    .extra("volatile", true)
    .description("聊天 bot 使用的 provider 路由 id；留空 = 继承默认会话的设置"),

  chatModel: Schema.string()
    .default("")
    .extra("volatile", true)
    .description("聊天 bot 使用的模型 id；留空 = 继承默认会话的设置"),

  chatReasoningEffort: Schema.union([
    Schema.const("off").description("Off（最快、最省钱）"),
    Schema.const("low").description("Low"),
    Schema.const("high").description("High"),
    Schema.const("max").description("Max（最慢、最强）"),
  ])
    .default("low")
    .extra("volatile", true)
    .description("聊天 bot 的思考等级"),

  userLabel: Schema.string()
    .default("用户")
    .extra("volatile", true)
    .description("提示词里怎么称呼使用者（会出现在人格守则和语音/图片说明里）"),

  // ── 会话通讯录（原 BUILTIN_CONTACTS，改成用户自己配）──
  contacts: Schema.dict(Schema.string())
    .default({})
    .extra("volatile", true)
    .description("会话通讯录：显示名 → 会话 ID。用于「找某某」派活/唤醒，留空则按会话标题动态匹配"),

  // 命令前缀固定为 @（@ls / @1 任务），不做配置项：
  // 前缀写在解析正则里，做成配置只会让人改了没反应。

  // ── bot 能力开关（每个都对应实现侧的 if 判断，见 chatbot/tools.ts）──
  // 语音与图片不做开关：能力恒开，界面只给稳定性/成本提示，不让用户关到用不了。
  botAllowDispatch: Schema.boolean()
    .default(false)
    .extra("volatile", true)
    .description("允许 bot 派活：关闭后不注册 notify_session 工具，bot 无法指挥你的其它会话"),

  botTools: Schema.array(Schema.string())
    .default([])
    .extra("volatile", true)
    .description("bot 可用的宿主工具名；留空 = 默认放开对话基本功能（读/搜索/技能/定时/待办/目标等）"),

  botMemoryMode: Schema.union([
    Schema.const("auto").description("自动（记忆少时全文注入，多了改摘要 + 按需展开）"),
    Schema.const("full").description("全量（每轮都把核心记忆全文注入，更费 token）"),
  ])
    .default("auto")
    .extra("volatile", true),
  botMemory: Schema.boolean()
    .default(true)
    .extra("volatile", true)
    .description("启用长期记忆（关闭后每轮不注入 MEMORY.md，也不提供 remember/recall 工具）"),

  botSegments: Schema.union([
    Schema.const("2-4").description("2~4 条（默认，像真人发微信）"),
    Schema.const("1").description("合成一条（长文）"),
    Schema.const("2").description("2 条"),
    Schema.const("unlimited").description("不限（bot 自行决定）"),
  ])
    .default("2-4")
    .extra("volatile", true)
    .description("单次回复拆成几条微信消息"),
});




/** apply 收到的配置（schema 校验后的结果，字段都有默认值）。 */
export interface GatewayConfig {
  chatEnabled: boolean;
  /** bot 名字：决定人格文件名与新对话标题 */
  botName: string;
  chatProvider: string;
  chatModel: string;
  chatReasoningEffort: string;
  userLabel: string;
  contacts: Record<string, string>;
  botAllowDispatch: boolean;
  botTools: string[];
  botMemory: boolean;
  botMemoryMode: string;
  botSegments: string;
}

/**
 * 把 schemastery 的 volatile 引用解包成普通值。
 *
 * ⚠️ 事故根因：字段标了 .extra("volatile", true) 后，Config 返回的
 * 字段值是 cosmokit 的「volatile 引用对象」（形如 { get, [Symbol(volatile.write)] }），
 * 不是普通字符串/对象。直接对它调 .trim 会抛 TypeError → apply 抛错 → 整个插件加载失败
 * （DSH 插件页显示「异常」，微信通道全断）。
 *
 * 实现：遇到有 get 的引用就取真值，递归处理。
 */
export function plainConfig(value: unknown): unknown {
  if (value && typeof (value as { get?: unknown }).get === "function") {
    return plainConfig((value as { get: () => unknown }).get());
  }
  if (Array.isArray(value)) return value.map(plainConfig);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, plainConfig(item)])
    );
  }
  return value;
}

/**
 * schema 生成的默认值（模块加载时算一次，并解包掉 volatile 引用）。
 * 用作"用户没配这个字段"时的兜底。
 */
export const CONFIG_DEFAULTS = plainConfig(Config({})) as GatewayConfig;

/**
 * 允许写入的配置字段名单（来自 schema 本身，不另抄一份）。
 *
 * 为什么需要：桥面按 schema 逐个校验提交上来的键，遇到 schema 里没有的键会整次拒绝。
 * 老版本留在配置文件里的已删字段（用户升级前保存过）因此会让保存永远 500，
 * 而界面上没有任何线索。保存前按这份名单过滤，历史脏键就不会再把保存卡死。
 */
export const CONFIG_FIELDS: string[] = Object.keys(
  ((Config as unknown as { dict?: Record<string, unknown> }).dict ?? {}) as Record<string, unknown>
);
