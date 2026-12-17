/**
 * bot 可勾选的工具目录。
 *
 * 宿主不向外暴露「某个工具是谁注册的」，所以这里用一份内置工具名清单做划分：
 * 清单内算「DeepSeek Harness 自带」，清单外算「第三方插件提供」。清单需要随宿主
 * 版本更新——新增的内置工具在更新前会落进第三方组（默认不勾），这比反过来
 * （把陌生工具当自带默认放行）安全。
 */

/** 宿主自带工具的名字。由宿主各 dsh-tool-* 包声明的 name 汇总而来。 */
export const BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set([
  "ask_user_question",
  "bash",
  "cordis_inspect_list",
  "cordis_inspect_query",
  "create_goal",
  "create_worktree",
  "edit",
  "get_goal",
  "glob",
  "grep",
  "interrupt_agent",
  "job_kill",
  "job_list",
  "job_output",
  "list_agents",
  "list_mcp_resource_templates",
  "list_mcp_resources",
  "list_subagent_models",
  "load_workspace_dependencies",
  "present",
  "pwsh",
  "ralph",
  "read",
  "read_image",
  "read_mcp_resource",
  "schedule_create",
  "schedule_delete",
  "schedule_list",
  "schedule_update",
  "send_message",
  "session_event_read",
  "session_event_search",
  "session_event_trace",
  "session_search",
  "session_trace",
  "skill",
  "spawn_teammate",
  "str_replace_editor",
  "team_task_create",
  "team_task_get",
  "team_task_list",
  "team_task_update",
  "terminal_close",
  "terminal_list",
  "terminal_open",
  "terminal_read",
  "terminal_send",
  "terminal_signal",
  "todo_write",
  "update_goal",
  "wait_agent",
  "web_fetch",
  "web_search",
  "working_directory",
  "write",
]);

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

/** 工具名是否属于「会改动机器或对外发送」那一类。 */
export function isWriteLike(name: string): boolean {
  return WRITE_LIKE_PATTERN.test(name);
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
    try {
      const view = service?.view?.(scope);
      if (view !== undefined) {
        if (view.visible instanceof Map) {
          for (const [name, definition] of view.visible) addEntry(name, definition);
        }
        return;
      }
      const visible = service?.visible?.(scope);
      if (visible !== undefined) {
        if (visible instanceof Map) {
          for (const [name, definition] of visible) addEntry(name, definition);
        }
        return;
      }
      const all = service?.getAll?.(scope);
      if (Array.isArray(all)) {
        for (const definition of all) addEntry(definition?.name, definition);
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
      group: BUILTIN_TOOL_NAMES.has(name) ? "builtin" : "third",
      writeLike: isWriteLike(name),
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 默认勾选：宿主自带的只读工具。
 *
 * 第三方插件带来的工具默认一个都不勾——用户装了什么、用不用得到，我们不知道也不该替
 * 他决定；写文件和执行命令这类自带工具同样默认不勾，避免默认就把机器交出去。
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
