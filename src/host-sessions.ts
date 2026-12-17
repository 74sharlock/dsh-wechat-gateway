/**
 * 通过宿主服务读会话列表：sessionQuery（会话全集 + 最新标题）与
 * workspaceRegistry（工作区归属 + 归档集合）。
 *
 * 这跟 DSH 自己的会话列表吃的是同一份数据；服务不可用时返回 undefined，
 * 由调用方退回磁盘扫描。
 */
import type { Context } from "@deepseek-ai/cordis";

interface SessionHeaderLike {
  id?: unknown;
  cwd?: unknown;
  createdAt?: unknown;
  origin?: unknown;
}

interface SessionRecordLike {
  header?: SessionHeaderLike;
  live?: boolean;
  persisted?: boolean;
}

interface TitleSnapshotLike {
  title?: unknown;
}

interface TitleResultLike {
  sessionId?: unknown;
  status?: unknown;
  value?: { title?: TitleSnapshotLike };
}

interface SessionQueryLike {
  listSessions?: (signal?: AbortSignal) => Promise<SessionRecordLike[]>;
  readTitleSnapshots?: (sessionIds: readonly string[], signal?: AbortSignal) => Promise<TitleResultLike[]>;
}

interface WorkspaceLike {
  id?: unknown;
  path?: unknown;
  title?: unknown;
  sessionIds?: unknown;
}

interface WorkspaceRegistryLike {
  list?: () => WorkspaceLike[];
  archivedSessionIds?: unknown;
}

export interface HostSessionRow {
  id: string;
  title: string;
  workspace: string;
}

function basenameOf(input: string): string {
  const parts = input.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : input;
}

function readService<T>(ctx: Context, name: string): T | undefined {
  const getter = (ctx as unknown as { get?: (key: string) => unknown }).get;
  let value: unknown;
  try {
    if (typeof getter === "function") value = getter.call(ctx, name);
  } catch {
    value = undefined;
  }
  if (value === undefined) value = (ctx as unknown as Record<string, unknown>)[name];
  return value as T | undefined;
}

export async function listSessionsFromHost(ctx: Context, limit = 500): Promise<HostSessionRow[] | undefined> {
  const query = readService<SessionQueryLike>(ctx, "sessionQuery");
  if (typeof query?.listSessions !== "function" || typeof query?.readTitleSnapshots !== "function") return undefined;
  const registry = readService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");

  let records: SessionRecordLike[];
  try {
    records = await query.listSessions();
  } catch {
    return undefined;
  }
  if (!Array.isArray(records)) return undefined;

  const archived = new Set<string>();
  try {
    if (Array.isArray(registry?.archivedSessionIds)) {
      for (const value of registry.archivedSessionIds) archived.add(String(value));
    }
  } catch {
    /* 读不到归档集合按未归档处理 */
  }

  const workspaceOf = new Map<string, string>();
  try {
    for (const ws of registry?.list?.() ?? []) {
      const title = typeof ws?.title === "string" ? ws.title.trim() : "";
      const name = title || basenameOf(typeof ws?.path === "string" ? ws.path : "");
      if (!Array.isArray(ws?.sessionIds)) continue;
      for (const sessionId of ws.sessionIds) {
        const id = String(sessionId);
        if (!workspaceOf.has(id)) workspaceOf.set(id, name);
      }
    }
  } catch {
    /* 工作区名拿不到就留空 */
  }

  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    const id = String(record?.header?.id ?? "");
    if (!id.startsWith("session-") || seen.has(id)) continue;
    if (archived.has(id)) continue;
    if (String(record?.header?.origin ?? "") === "subagent") continue;
    seen.add(id);
    candidates.push(id);
  }

  const titles = new Map<string, string>();
  try {
    const results = await query.readTitleSnapshots(candidates);
    for (const result of results ?? []) {
      if (result?.status !== "fulfilled") continue;
      const title = result.value?.title?.title;
      if (typeof title === "string" && title.trim().length > 0) titles.set(String(result.sessionId), title.trim());
    }
  } catch {
    return undefined;
  }

  const rows: HostSessionRow[] = [];
  for (const id of candidates) {
    const title = titles.get(id) ?? "";
    if (title === "") continue;
    rows.push({ id, title, workspace: workspaceOf.get(id) ?? "" });
  }
  return rows.slice(0, limit);
}
