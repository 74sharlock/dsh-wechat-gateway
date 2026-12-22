/**
 * 聊天模块的公共类型。
 *
 * 集中在这里是为了打断「chatbot / wechat / index 三边互相引用」的循环依赖：
 * 类型只在编译期使用，不产生运行时代码，谁都能引。
 */

export interface ChatBotEntry {
  /** 注入提示词用的名字（来自插件配置，与人格文件内容无关） */
  name: string;
  /** 绑定的 DSH 会话 id —— 同时是人格文件名 */
  sessionId: string;
  /** 人格文件绝对路径 */
  personaFile: string;
}

/** 单人格配置：bot 只有一个，会话 id 存数据目录里的 bot.json。 */
export interface ChatbotConfig {
  /** 总开关：关掉时无 @ 消息回落到原来的默认会话 */
  enabled: boolean;
  /** 数据目录（固定，不由用户配置） */
  workDir: string;
  /** 注入用的名字 */
  botName: string;
  /** 当前 bot 的会话 id；空 = 还没建 bot */
  sessionId: string;
  /** 思维强度：缺省 low；可写 off（关思维链）/high/max 覆盖 */
  reasoningEffort?: string;
  /** 显式指定模型；不写则继承「当前默认会话」的 provider/model */
  provider?: string;
  model?: string;
  /**
   * 通讯录：人格/别名 → 会话标题关键字数组。
   * 用户说的称呼和会话实际标题常常对不上（别名 vs 标题），靠这张表才能命中。
   */
  contacts?: Record<string, string[] | ContactEntry>;
  /** bot 可用的宿主工具名；空 = 用默认勾选（对话基本功能） */
  botTools?: string[];
}

export interface RuntimeDefaults {
  /** 是否启用聊天 bot（关掉只保留命令模式） */
  chatEnabled?: boolean;
  /** 注入用的名字 */
  botName?: string;
  /** 聊天 bot 的 provider；空 = 继承默认会话 */
  provider?: string;
  /** 聊天 bot 的模型；空 = 继承默认会话 */
  model?: string;
  /** 聊天 bot 的思考等级；空 = low */
  reasoningEffort?: string;
  /** 提示词里对使用者的称呼（默认「用户」） */
  userLabel?: string;
  /** 通讯录：显示名 → 会话 ID（用户自己配，默认空） */
  contacts?: Record<string, string>;
  /** 允许派活给其它会话（默认 false —— bot 能指挥用户的其他会话，是安全边界） */
  allowDispatch?: boolean;
  /** bot 可用的宿主工具名；空 = 用默认勾选（对话基本功能） */
  botTools?: string[];
  /** 启用长期记忆（关掉则不注入 MEMORY.md、不注册 remember/recall） */
  memory?: boolean;
  /** 记忆注入方式：auto（超阈值转摘要注入）/ full（永远全文注入） */
  memoryMode?: string;
  /** 单次回复拆成几条微信消息："2-4" | "1" | "2" | "unlimited" */
  segments?: string;
}

export interface ContactEntry {
  keywords: string[];
  sessionId?: string;
}

export interface CreateBotResult {
  ok: boolean;
  bot?: ChatBotEntry;
  error?: string;
  /** 挂接到的分组名（GUI 左侧显示用） */
  workspaceTitle?: string;
  /** 挂接分组失败的原因（不影响会话本身，只影响分组显示） */
  attachError?: string;
}

export interface ChatInboundImage {
  /** 允许的图片媒体类型 */
  mediaType: string;
  /** base64 编码的图片字节 */
  data: string;
  /** 文件名（显示用，不解释为路径） */
  name?: string;
  /** 已落盘的本地路径（仅用于提示文案） */
  localPath?: string;
}

export interface ChatToolDeps {
  /** 发一条微信消息给用户（由 WechatBridge 提供） */
  sendText: (text: string) => Promise<{ ok: boolean; error?: string }>;
  /** 发一张本地图片给用户（由 WechatBridge.sendMedia 提供） */
  sendImage?: (path: string) => Promise<{ ok: boolean; error?: string }>;
  /**
   * 插件所在的 host context。取 host 级服务（如 schedule）时优先用它 ——
   * agent.ctx.get 在部分 scope 下拿不到 host 服务。
   */
  hostCtx?: { get?: (name: string) => unknown };
}

/**
 * 给聊天 agent 注册 bot 的工具：chat_send / remember / recall。
 * 只注册给「当前聊天人格」那个 agent，别的会话一个都不给。
 * @returns 注销函数
 */
