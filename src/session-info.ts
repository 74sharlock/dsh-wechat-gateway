/**
 * Session helpers shared by the mail and WeChat bridges.
 *
 * 标题解析分两层（修复「@ls 全部显示未命名」时加的兜底）：
 *   ① DSH 的 sessionTitle 服务：`ctx.sessionTitle.get(session)?.title`
 *      —— 前提是插件 `inject` 里声明了 `sessionTitle`；cordis 4 下未声明的服务
 *      属性拿不到值、会**静默返回 undefined**（这正是上次升级后全部变「未命名」的
 *      根因：inject 里丢了 sessionTitle，而这里 try/catch 又把信号吞了）。
 *   ② 会话日志兜底：直接折 `session/title` 事件（标题的唯一真相本来就在日志里，
 *      0.2.1 的 session-title 内部 foldSessionTitle 也是这么做的）。
 *
 * 服务不可用时会**告警一次**（不再静默），避免同类回归再次无声无息。
 */
import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";

interface SessionTitleSnapshot {
  title?: unknown;
}

/** 只依赖用到的形状，不 import dsh 版本的内部类型。 */
interface SessionLike {
  snapshotEvents?: () => Array<{ type?: string; data?: { title?: unknown } }>;
}

interface SessionTitleServiceLike {
  get?: (session: unknown) => SessionTitleSnapshot | undefined;
  titleOf?: (session: unknown) => string | undefined;
}

let warnedMissingService = false;

function clean(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * 从任意 ctx 里取服务：先走 ctx.get（不受 inject 限制），再退回属性访问。
 *
 * 用属性访问拿没在 inject 里的服务，cordis 4 会直接抛
 * `cannot get property "xxx" without inject`。agent.ctx 这种派生上下文里读
 * sessionTitle 就会踩到，所以统一从这里取。
 */
function serviceOf<T>(ctx: unknown, name: string): T | undefined {
  const c = ctx as { get?: (key: string) => unknown } | undefined;
  try {
    if (typeof c?.get === "function") {
      const viaGet = c.get(name);
      if (viaGet !== undefined) return viaGet as T;
    }
  } catch {
    /* 落回属性访问 */
  }
  try {
    return (ctx as Record<string, unknown> | undefined)?.[name] as T | undefined;
  } catch {
    return undefined;
  }
}

function sessionTitleService(ctx: Context): SessionTitleServiceLike | undefined {
  return serviceOf<SessionTitleServiceLike>(ctx, "sessionTitle");
}

/** ① 服务路径。 */
function titleFromService(ctx: Context, agent: Agent): string | null {
  const svc = sessionTitleService(ctx);
  if (!svc) return null;
  try {
    const viaGet = clean(svc.get?.(agent.session)?.title);
    if (viaGet) return viaGet;
    const viaTitleOf = typeof svc.titleOf === "function" ? clean(svc.titleOf(agent.session)) : null;
    if (viaTitleOf) return viaTitleOf;
  } catch {
    // 服务存在但调用失败 —— 交给日志兜底
  }
  return null;
}

/** ② 日志兜底：取最后一条 `session/title` 事件的标题。 */
function titleFromLog(agent: Agent): string | null {
  const session = agent.session as unknown as SessionLike;
  if (typeof session?.snapshotEvents !== "function") return null;
  try {
    const events = session.snapshotEvents();
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event?.type !== "session/title") continue;
      const title = clean(event.data?.title);
      if (title) return title;
    }
  } catch {
    // 日志也不可用 —— 返回 null
  }
  return null;
}

/** 服务缺失时告警一次（避免下次又静默退化成「全部未命名」）。 */
function warnServiceMissingOnce(ctx: Context, usedFallback: boolean): void {
  if (warnedMissingService) return;
  warnedMissingService = true;
  const message =
    "gateway: ctx.sessionTitle 不可用（检查插件 inject 是否包含 sessionTitle）" +
    (usedFallback ? "，已回退到会话日志折 title" : "，日志兜底也没取到标题");
  try {
    ctx.logger?.warn?.(message);
  } catch {
    // 没有 logger 不影响主流程
  }
  console.warn(`[gateway] ${message}`);
}

/**
 * Read a session's title.
 * Titles are generated after the first eligible user message; a session that
 * has none yet (or a deployment without the service) yields null.
 */
export function readSessionTitle(ctx: Context, agent: Agent): string | null {
  const svc = sessionTitleService(ctx);
  if (svc) {
    const fromService = titleFromService(ctx, agent);
    if (fromService) return fromService;
    // 服务在，但该会话可能确实还没生成标题（旧迁移会话除外）—— 再用日志兜底一次
    return titleFromLog(agent);
  }
  const fromLog = titleFromLog(agent);
  warnServiceMissingOnce(ctx, fromLog !== null);
  return fromLog;
}

/**
 * 顶层 agent 列表。
 *
 * 0.2.x 有 `agents.roots()`（只取没有父 agent 的顶层会话）；0.3 移除了 `roots`，
 * 只剩 `list()`（全部 live）。这里先试 roots、再回退 list —— 宁可多拿几个，
 * 也不能因为方法不存在直接把插件启动搞挂。
 */
export function rootsOf(ctx: unknown): Agent[] {
  const agents = serviceOf<{ roots?: () => Agent[]; list?: () => Agent[] }>(ctx, "agents");
  if (!agents) return [];
  try {
    if (typeof agents.roots === "function") {
      const roots = agents.roots();
      if (Array.isArray(roots)) return roots;
    }
  } catch {
    /* 落到 list 兜底 */
  }
  try {
    if (typeof agents.list === "function") {
      const all = agents.list();
      if (Array.isArray(all)) return all;
    }
  } catch {
    /* 拿不到就当空 */
  }
  return [];
}

/**
 * 列出当前活着的会话。
 *
 * 0.2.1 的 `agents.roots` 是 `list.filter(entry => entry.owner === undefined)`，
 * 大部分会话都带 owner（非顶层），于是 roots 只剩 1 个 → @ls 会话列表
 * 只列一条（实测：控制台 `handleListSessions - 1 root agents`）。
 * 所以**展示用**必须走 `list`；roots 只用于"默认注入目标"这类顶层语义。
 */
export function listLiveAgents(ctx: Context): Agent[] {
  const agents = serviceOf<{ list?: () => Agent[]; roots?: () => Agent[] }>(ctx, "agents");
  try {
    if (typeof agents?.list === "function") {
      const all = agents.list();
      if (Array.isArray(all) && all.length > 0) return all;
    }
  } catch {
    // 落到 roots 兜底
  }
  try {
    return agents?.roots?.() ?? [];
  } catch {
    return [];
  }
}
