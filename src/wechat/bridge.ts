/** 微信通道主体：状态、生命周期、日志与发送队列。
 *
 *  纯逻辑按功能分在同目录文件里，统一以 `fn.call(this, ...)` 复用本类状态；
 *  类本身只保留跨模块共用的底座、对外 API 与生命周期。
 *  成员不设 private：兄弟模块要读写同一份状态，靠目录边界而不是访问修饰符隔离。
 */




import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";


import type { WechatConfig } from "../types.js";


import { notifyStart, pollLoop } from "./lifecycle.js";
import { MIN_SEND_INTERVAL_MS } from "./constants.js";
import { WeixinMessage } from "./protocol.js";
import type { CollectDraft } from "./collect.js";
import { sendQueuedText as sendQueuedTextImpl, sendMedia as sendMediaImpl, sendMediaBuffer as sendMediaBufferImpl, sendTextToOwner as sendTextToOwnerImpl, sendImageToOwner as sendImageToOwnerImpl } from "./outbound.js";

export class WechatBridge {
  ctx: Context;

  config: WechatConfig;

  running = false;

  getUpdatesBuf = "";

  loopPromise: Promise<void> | null = null;

  /** Track processed message UIDs to avoid double-processing. */
  recentContexts = new Set<string>();

  /** 最近一条入站消息的 context_token —— 主动发消息时优先用它） */
  lastContextToken = "";

  /** 本轮 chat_send 调用计数：用于判断 bot 是否自己发了消息，避免重复回传 */
  chatSendCount = 0;

  /**
   * 待确认的建人格请求。
   * 所以必须二次确认后才落盘 —— 先回显「人格名 + 设定摘要」，他回 Y 才建。
   */
  pendingBotCreate: { at: number } | null = null;

  /** 多行收集草稿（全局一个；null = 没在收集）。 */
  collect: CollectDraft | null = null;

  /**
   * 聊天消息串行队列。用户连发几条时按顺序处理，但 **不阻塞主轮询循环**
   * （以前每条都 await 到 bot 回完，长任务会把整个微信收消息卡住）。
   */
  chatQueue: Promise<unknown> = Promise.resolve();

  /**
   * 主动发送队列：所有 sendText / sendMedia 串行通过它。
   *
   * iLink 的 sendmessage 有窗口内配额，并发或高频会直接返回
   * ret=-2 prepare failed，且触发后进入冷却（冷却期内所有发送都失败）。
   * 串行 + 最小间隔 + 退避重试是唯一稳妥的做法。
   */
  sendQueue: Promise<unknown> = Promise.resolve();

  /** 当前排队等待处理的聊天消息数（>0 表示 bot 还在忙）。 */
  pendingChatJobs = 0;

  /**
   * 注入任务的收尾链（按 agent 各一条）。
   *
   * 为什么要分链：等 agent 跑完可能要好几分钟，绝不能占着轮询主循环——
   * 一旦占住，后面所有微信消息都收不到、也回不了。不同会话之间用各自的链，
   * 互不阻塞；同一个会话的多次注入仍然按顺序收尾，避免回复错位。
   */
  taskTails = new WeakMap<object, Promise<unknown>>();

  /** 合并窗口内攒下的聊天消息（窗口到期一次性处理）。 */
  chatMergeBuffer: Array<{
    from: string;
    text: string;
    msg: WeixinMessage;
    /** 同一窗口内被这条覆盖掉的条数（补发修正） */
    dropped?: number;
    /** 带媒体（图/语音）的那条原始消息；合并时不能被空媒体的消息顶掉 */
    mediaMsg?: WeixinMessage;
  }> = [];

  /** 合并窗口计时器。 */
  chatMergeTimer: ReturnType<typeof setTimeout> | null = null;

  /** 这一轮排队是否已经提示过用户（避免连发几条就刷屏几次）。 */
  queueNoticeSent = false;

  /** 上一条消息发出的时间戳（毫秒），用于计算最小间隔。 */
  lastSendAt = 0;

  /**
   * 把一个耗时的收尾动作放到后台执行（不阻塞轮询主循环）。
   *
   * @param agentKey 用于分链的对象（同一个 agent 的收尾串行，不同 agent 并行）
   */
  runInBackground(agentKey: object, fn: () => Promise<void>): void {
    const prev = this.taskTails.get(agentKey) ?? Promise.resolve();
    const next = prev.then(fn).catch((err) => {
      this.logWarn("后台收尾失败", err);
    });
    this.taskTails.set(agentKey, next);
  }

  /** 把一次发送排进串行队列，保证不并发、且与上一条至少隔 MIN_SEND_INTERVAL_MS。 */
  async runSend<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.sendQueue;
    let release!: () => void;
    this.sendQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev.catch(() => undefined);
    try {
      const wait = MIN_SEND_INTERVAL_MS - (Date.now() - this.lastSendAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return await fn();
    } finally {
      this.lastSendAt = Date.now();
      release();
    }
  }

  constructor(ctx: Context, config: WechatConfig) {
    this.ctx = ctx;
    this.config = config;
  }

  /** Log to both DSH context logger and terminal console. */
  /**
   * 结构化日志（**不打控制台**）。
   * 会暴露隐私 —— 只有生命周期
   * 事件走 logStartup，其余只留在 logger 里。
   */
  log(msg: string): void {
    this.ctx.logger.info(`gateway.wechat: ${msg}`);
  }

  /** 生命周期日志（启动/停止），唯一允许出现在控制台的信息，不含任何内容。 */
  logStartup(msg: string): void {
    this.ctx.logger.info(`gateway.wechat: ${msg}`);
    console.log(`[gateway-wechat] ${msg}`);
  }

  logWarn(msg: string, err?: unknown): void {
    this.ctx.logger.warn(`gateway.wechat: ${msg}`, err ?? "");
    console.warn(`[gateway-wechat] ${msg}`, err ?? "");
  }

  async start(): Promise<void> {
    this.running = true;
    this.logStartup("WeChat channel starting");
    await notifyStart.call(this);
    this.loopPromise = pollLoop.call(this);
    this.loopPromise.catch((err) => {
      this.logWarn("poll loop crashed", err);
    });
  }

  stop(): void {
    this.running = false;
  }

  /**
   * 取会话事件数组。
   *
   * 0.2.1（session v4）起 `Session` 不再暴露 `events` 属性，改为 `snapshotEvents`；
   * 直接读 `agent.session.events` 会拿到 undefined → `.length` 抛错 → /last、/status、
   * 任务结果回传全部失效（修复）。这里做兼容读，两个版本都能用。
   */
  sessionEvents(agent: Agent): Array<{ type?: string; time?: number; data?: unknown }> {
    const session = agent.session as unknown as {
      snapshotEvents?: () => Array<{ type?: string; time?: number; data?: unknown }>;
      events?: Array<{ type?: string; time?: number; data?: unknown }>;
    };
    if (typeof session?.snapshotEvents === "function") {
      try {
        return session.snapshotEvents();
      } catch {
        // 落到下面的兼容分支
      }
    }
    return Array.isArray(session?.events) ? session.events : [];
  }

  /** Extract visible text from an assistant message's content blocks. */
  extractAssistantText(content: unknown[]): string {
    const parts: string[] = [];
    for (const block of content) {
      const b = block as { type?: string; text?: string };
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
        parts.push(b.text.trim());
      }
    }
    return parts.join("\n").trim();
  }

  // ── 对外门面：实现见 outbound.ts，类只保留稳定签名 ──
  sendQueuedText(toUserId: string, text: string, contextToken?: string) {
    return sendQueuedTextImpl.call(this, toUserId, text, contextToken);
  }

  sendMedia(
    toUserId: string,
    filePath: string,
    text?: string,
    contextToken?: string,
    voicePlaytimeMs?: number
  ) {
    return sendMediaImpl.call(this, toUserId, filePath, text, contextToken, voicePlaytimeMs);
  }

  sendMediaBuffer(
    toUserId: string,
    filename: string,
    bytes: Uint8Array,
    text?: string,
    contextToken?: string
  ) {
    return sendMediaBufferImpl.call(this, toUserId, filename, bytes, text, contextToken);
  }

  sendTextToOwner(text: string) {
    return sendTextToOwnerImpl.call(this, text);
  }

  sendImageToOwner(path: string) {
    return sendImageToOwnerImpl.call(this, path);
  }
}
