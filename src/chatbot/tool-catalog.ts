/**
 * bot 可勾选的工具目录。
 *
 * 宿主不向外暴露「某个工具是谁注册的」：装在本机 DSH 里的 @deepseek-ai 包提供的
 * 算「DeepSeek Harness 自带」，其余算「第三方插件提供」。官方工具名由
 * official-tools 在运行时现读，不写死。
 */
import { officialToolNames } from "./official-tools.js";

/**
 * 会改动这台机器或对外发消息的工具名特征。
 *
 * 只用来决定默认值（默认不勾）和界面上的风险标记，不做能力评判——用户想勾随时能勾。
 */
const WRITE_LIKE_PATTERN =
  /(^|_)(write|edit|delete|remove|create|move|copy|rename|bash|shell|sh|pwsh|exec|execute|run|terminal|mkdir|rm|unlink|patch|apply|spawn|kill|install|send|post|publish|push|deploy|click|fill|type|press|navigate|upload|drag|evaluate|dispatch|present|update|interrupt)(_|$)/i;

/** PTC 模式的保留工具名：不属于可勾选范围。 */
const RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set(["run_code"]);

/**
 * bot 自己的工具：注册在 bot 的 agent 作用域里，restrict 管不到，也不需要勾选。
 *
 * 列出来只会让用户误点「清空」把它们摘掉——实际上摘不掉，反而造成界面与实际不一致。
 */
const BOT_PRIVATE_TOOLS: ReadonlySet<string> = new Set([
  "chat_send",
  "send_image",
  "save_image",
  "find_images",
  "look_image",
  "delete_image",
  "remember",
  "recall",
  "remind",
  "notify_session",
]);

export interface ToolCatalogEntry {
  name: string;
  description: string;
  /** builtin = DeepSeek Harness 自带；third = 其它插件注册 */
  group: "builtin" | "third";
  /** 写文件 / 执行命令 / 对外发送类：默认不勾 */
  writeLike: boolean;
}

/**
 * 对话的基本功能（默认勾选）里，名字带写操作词的那几个：
 *   - 定时器：schedule_create / schedule_edit（只改宿主的定时任务）
 *   - 会话内计划/目标：todo_write / create_goal / update_goal（只改当前会话的待办与目标）
 * 它们不动文件、不执行命令、不对外发送，不能按"写类"挡掉；
 * 其余自带工具里名字不带写操作词的（读/搜索/技能/子代理只读等）本来就默认勾选。
 */
const BASIC_CHAT_WRITE_NAMED_TOOLS: ReadonlySet<string> = new Set([
  "schedule_create",
  "schedule_edit",
  "todo_write",
  "create_goal",
  "update_goal",
]);

/** 工具名是否属于「会改动机器或对外发送」那一类。 */
export function isWriteLike(name: string): boolean {
  return !BASIC_CHAT_WRITE_NAMED_TOOLS.has(name) && WRITE_LIKE_PATTERN.test(name);
}

/** 宿主工具定义里本文件用到的字段。 */
interface HostToolDefinition {
  name?: string;
  description?: string;
}

/**
 * 宿主 tools 服务里「某作用域能看见哪些工具」的读口。
 *
 * 旧版只有 view(scope)（返回 { visible: Map }）；新版把它拆成 visible(scope)
 * （直接返回 Map）和 getAll(scope)（返回定义数组）。
 */
interface HostToolLookup {
  view?: (scope?: unknown) => { visible?: Map<string, HostToolDefinition> } | undefined;
  visible?: (scope?: unknown) => Map<string, HostToolDefinition> | undefined;
  getAll?: (scope?: unknown) => ReadonlyArray<HostToolDefinition> | undefined;
}

/**
 * 若干作用域能看到的工具表并集：name → definition。拿不到就返回空表。
 *
 * 为什么要并集：宿主一部分工具（读写文件、执行命令这类）注册在插件自己的作用域里，
 * 只有沿着 agent 的作用域链才解析得到；不同 agent 挂的插件不一样，只看一个会漏。
 *
 * 读口按宿主实际提供的那一个取：有 view 用 view（旧版），否则 visible，再否则 getAll。
 * 某个读口抛错时按「拿不到清单」处理，不让一次读取失败把整轮工具注册拖垮。
 */
function visibleToolDefinitions(
  hostCtx: { get?: (name: string) => unknown } | undefined,
  scopes: readonly unknown[]
): Map<string, { description?: string }> {
  const service = hostCtx?.get?.("tools") as HostToolLookup | undefined;
  const merged = new Map<string, { description?: string }>();
  const addEntry = (name: unknown, definition: HostToolDefinition | undefined): void => {
    if (typeof name !== "string" || merged.has(name)) return;
    merged.set(name, definition ?? {});
  };
  const addScope = (scope: unknown): void => {
    // 0.2.x：view(scope) → { visible: Map }
    try {
      const view = service?.view?.(scope);
      if (view !== undefined) {
        if (view.visible instanceof Map) {
          for (const [name, definition] of view.visible) addEntry(name, definition);
        }
        return;
      }
    } catch {
      /* 换读口 */
    }
    // 0.3：getAll(scope) 才是模型真正看到的那份工具表（解析过 root / 限制后的完整定义）。
    // 不能用 visible(scope)：它只返回注册层里的一部分候选，会漏掉 schedule_create 这类工具。
    try {
      const all = service?.getAll?.(scope);
      if (Array.isArray(all)) {
        for (const definition of all) addEntry(definition?.name, definition);
        if (all.length > 0) return;
      }
    } catch {
      /* 换读口 */
    }
    try {
      const visible = service?.visible?.(scope);
      if (visible !== undefined && visible instanceof Map) {
        for (const [name, definition] of visible) addEntry(name, definition);
      }
    } catch {
      /* 读不到就保持原样：宁可 skipped，也不因为清单读取失败打断工具注册 */
    }
  };
  addScope(undefined);
  for (const scope of scopes) addScope(scope);
  return merged;
}

/**
 * 采集可勾选的宿主工具（已排除保留工具与 bot 私有工具）。
 *
 * bot 自己的工具（发消息、记记忆、发图）注册在 agent 自己的作用域里，restrict 管不到
 * 它们，也不需要用户勾选，所以这里只收继承来的那部分。
 */
export function collectToolCatalog(
  hostCtx: { get?: (name: string) => unknown } | undefined,
  scopes: readonly unknown[] = []
): ToolCatalogEntry[] {
  const entries: ToolCatalogEntry[] = [];
  for (const [name, definition] of visibleToolDefinitions(hostCtx, scopes)) {
    if (RESERVED_TOOL_NAMES.has(name) || BOT_PRIVATE_TOOLS.has(name)) continue;
    const description = typeof definition?.description === "string" ? definition.description : "";
    entries.push({
      name,
      description,
      group: officialToolNames().has(name) ? "builtin" : "third",
      writeLike: isWriteLike(name),
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 默认勾选：对话的基本功能（宿主自带工具里的读/搜索/技能/定时/待办/目标/子代理等）。
 *
 * 按「对话能不能正常用」来定，不按是否写文件：定时任务的建/改、待办、目标这些名字带
 * 写操作词，但只改会话自己的状态，属于基本功能，默认勾选。第三方插件带来的工具默认
 * 一个都不勾——用户装了什么、用不用得到，我们不知道也不该替他决定；改文件、执行命令
 * 这类会动这台机器的自带工具同样默认不勾，避免默认就把机器交出去。
 */
export function defaultSelection(catalog: ToolCatalogEntry[]): string[] {
  return catalog.filter((entry) => entry.group === "builtin" && !entry.writeLike).map((entry) => entry.name);
}

/**
 * 把「用户勾选的工具名」解析成 restrict 能吃的白名单。
 *
 * 配置里可能留着已经卸载的工具名，而 restrict 对不认识的名字会直接抛错，
 * 所以这里必须过滤成「当前真正存在的工具」。勾选为空 = 还没配过，用默认勾选。
 */
export function resolveAllowlist(catalog: ToolCatalogEntry[], selected: string[] | undefined): string[] {
  const available = new Set(catalog.map((entry) => entry.name));
  const wanted = selected && selected.length > 0 ? selected : defaultSelection(catalog);
  const allow: string[] = [];
  for (const name of wanted) {
    if (available.has(name) && !allow.includes(name)) allow.push(name);
  }
  return allow;
}
