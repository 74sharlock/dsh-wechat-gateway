/** 扫 DSH 的 sessions 目录拿会话清单：优先读 workspace.json 索引，缺失时扫磁盘兜底。 */
/**
 * config-api.ts —— 微信网关的 Web UI 配置接口（
 *
 * 为什么单独一个文件：index.ts 里已经堆了微信/bot 两套东西，配置接口
 * 还要读会话列表、模型目录、人格文件、状态，放一起会失控。
 *
 * 端点一览（全部只允许本机访问）：
 *   GET    /plugins/wechat-gateway/config   读当前配置
 *   PATCH  /plugins/wechat-gateway/config   写配置（含建目录/建对话/写人格的副作用）
 *   GET    /plugins/wechat-gateway/sessions 列出所有 DSH 对话（通讯录改成选择器）
 *   GET    /plugins/wechat-gateway/models   列出 provider/模型（模型选择器用）
 *   GET    /plugins/wechat-gateway/persona  读 bot 人格正文
 *   PUT    /plugins/wechat-gateway/persona  写 bot 人格正文
 *   GET    /plugins/wechat-gateway/status   连接状态 + bot 对话状态
 *   POST   /plugins/wechat-gateway/reset    重置 bot 对话（新建一个）
 */

import { existsSync, readFileSync } from "node:fs";


import { closeSync, openSync, readSync, readdirSync as readDir, statSync as statSize } from "node:fs";
import { join as pathJoin } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { dshHome } from "./bot-dir.js";

/** 会话目录：$DSH_HOME/sessions。 */
export function sessionsRoot(): string {
  return pathJoin(dshHome(), "sessions");
}

/** 一个会话的扫描结果。 */
export interface ScannedSession {
  id: string;
  title: string;
  workspace: string;
  /** 最后修改时间（毫秒），用于排序 */
  mtimeMs: number;
  /** 是否在当前进程里活着（由调用方用 agents.roots 标记） */
  live?: boolean;
}

/** zstd 帧 magic（多帧追加流要逐帧切）。 */
export const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/**
 * 从一个会话日志里抽标题。
 *
 * 只读文件开头最多 maxBytes 字节：标题由第一轮对话生成，一定在早期事件里；
 * 整份日志可能几十 MB，全读会把端点拖死。
 */
export function titleFromSessionFile(file: string, maxBytes = 192 * 1024): string {
  let fd: number | undefined;
  try {
    const size = statSize(file).size;
    const bytes = Math.min(size, maxBytes);
    if (bytes <= 0) return "";
    fd = openSync(file, "r");
    const buf = Buffer.alloc(bytes);
    readSync(fd, buf, 0, bytes, 0);

    // 按 magic 切帧（最后可能是不完整帧，跳过）
    const starts: number[] = [];
    let cursor = 0;
    for (;;) {
      const at = buf.indexOf(ZSTD_MAGIC, cursor);
      if (at < 0) break;
      starts.push(at);
      cursor = at + 4;
    }
    let title = "";
    for (let i = 0; i < starts.length; i++) {
      const end = i + 1 < starts.length ? starts[i + 1] : buf.length;
      let plain: string;
      try {
        plain = zstdDecompressSync(buf.subarray(starts[i], end)).toString("utf-8");
      } catch {
        continue; // 不完整帧/损坏帧跳过
      }
      for (const line of plain.split(String.fromCharCode(10))) {
        if (!line.includes("session/title")) continue;
        try {
          const event = JSON.parse(line) as { type?: string; data?: { title?: unknown } };
          if (event?.type !== "session/title") continue;
          const candidate = typeof event.data?.title === "string" ? event.data.title.trim() : "";
          if (candidate) title = candidate; // 取最后一个（后面可能被改名覆盖）
        } catch {
          /* 单行坏了不影响整份 */
        }
      }
    }
    return title;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/** 新版投影缓存（一个总文件）里每个会话的标题与轮次。 */
function readProjectionStore(home: string): Map<string, { title: string; turns: number }> {
  const out = new Map<string, { title: string; turns: number }>();
  const storeFile = pathJoin(home, "storages", "session_projcache.json");
  if (!existsSync(storeFile)) return out;
  try {
    const parsed = JSON.parse(readFileSync(storeFile, "utf-8")) as {
      tables?: {
        sessions?: Record<
          string,
          { rows?: { title?: { val?: unknown }; sessionStats?: { val?: { turns?: number } } } }
        >;
      };
    };
    for (const [id, record] of Object.entries(parsed.tables?.sessions ?? {})) {
      const title = typeof record?.rows?.title?.val === "string" ? record.rows.title.val.trim() : "";
      const turns = Number(record?.rows?.sessionStats?.val?.turns ?? 0) || 0;
      if (title !== "" || turns > 0) out.set(id, { title, turns });
    }
  } catch {
    /* 总文件坏了就当没有，走旧缓存/日志 */
  }
  return out;
}

/**
 * 列出「未归档且非空」的会话（通讯录用）。
 *
 * 数据源：
 *   ① 会话全集 = workspace.json 的 sessionIds ∪ 磁盘 sessions 目录里扫到的 id
 *      —— 只信 sessionIds 会漏掉没被工作区收录的会话；
 *   ② 归档判定看 workspace.json 的 global.archivedSessionIds
 *      —— 新版里归档会话仍留在 sessionIds 里，必须显式剔除；
 *   ③ 标题/轮次优先读投影缓存（新版总文件 session_projcache.json，旧版逐文件缓存兜底），
 *      都没有才回退读会话日志前 192KB 找 session/title；
 *   ④ 没标题也没轮次的当作空会话（点错加号建的），跳过。
 */
export function scanAllSessions(limit = 500): ScannedSession[] {
  const home = dshHome();
  const indexFile = pathJoin(home, "storages", "workspace.json");
  const cacheDir = pathJoin(home, "storages", "session_projcache", "sessions");
  if (!existsSync(indexFile)) return scanDiskFallback(limit);

  type WorkspaceEntry = { path?: string; title?: string; sessionIds?: string[] };
  let workspaces: Record<string, WorkspaceEntry> = {};
  const archived = new Set<string>();
  try {
    const parsed = JSON.parse(readFileSync(indexFile, "utf-8")) as {
      global?: { archivedSessionIds?: unknown };
      tables?: { workspaces?: Record<string, WorkspaceEntry> };
    };
    workspaces = parsed.tables?.workspaces ?? {};
    if (Array.isArray(parsed.global?.archivedSessionIds)) {
      for (const value of parsed.global.archivedSessionIds) if (typeof value === "string") archived.add(value);
    }
  } catch {
    return scanDiskFallback(limit);
  }

  // 先把 sessionId → 会话日志文件 的索引建好（扫一次目录）
  const fileIndex = buildSessionFileIndex();
  const projected = readProjectionStore(home);

  // 会话 → 工作区显示名（出现在多个工作区时取第一个）
  const wsName = new Map<string, string>();
  for (const key of Object.keys(workspaces)) {
    const ws = workspaces[key];
    const projectName = (ws?.title || "").trim() || basename(ws?.path || key);
    for (const sessionId of ws?.sessionIds ?? []) {
      const id = String(sessionId);
      if (!wsName.has(id)) wsName.set(id, projectName);
    }
  }

  const ids = new Set<string>([...wsName.keys(), ...fileIndex.keys()]);
  const out: ScannedSession[] = [];
  for (const id of ids) {
    if (!id.startsWith("session-") || archived.has(id)) continue;
    const uuid = id.replace(/^session-/, "");
    let title = "";
    let turns = 0;
    let mtimeMs = 0;

    const info = projected.get(id);
    if (info !== undefined) {
      title = info.title;
      turns = info.turns;
    }
    // 旧版逐文件缓存（新版总文件没有这个 id 时兜底）
    if (title === "" && turns === 0) {
      const cacheFile = pathJoin(cacheDir, `${uuid}.json`);
      if (existsSync(cacheFile)) {
        try {
          const cache = JSON.parse(readFileSync(cacheFile, "utf-8")) as {
            record?: {
              title?: { val?: unknown };
              rows?: { sessionStats?: { val?: { turns?: number } } };
            };
          };
          title = typeof cache.record?.title?.val === "string" ? cache.record.title.val.trim() : "";
          turns = Number(cache.record?.rows?.sessionStats?.val?.turns ?? 0) || 0;
        } catch {
          /* 缓存坏了走日志 */
        }
      }
    }

    const sessionFile = fileIndex.get(id);
    if (title === "" && sessionFile !== undefined) title = titleFromSessionFile(sessionFile);
    if (sessionFile !== undefined) {
      try {
        mtimeMs = statSize(sessionFile).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
    }

    // 空会话（点错加号、从没说过话）：没标题也没轮次
    if (title === "" && turns === 0) continue;

    out.push({ id, title, workspace: wsName.get(id) ?? "", mtimeMs });
  }

  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, limit);
}

/** 扫一次 sessions 目录，建 sessionId → 日志文件 的索引。 */
export function buildSessionFileIndex(): Map<string, string> {
  const index = new Map<string, string>();
  const root = sessionsRoot();
  if (!existsSync(root)) return index;
  let workspaces: string[] = [];
  try {
    workspaces = readDir(root);
  } catch {
    return index;
  }
  for (const workspace of workspaces) {
    const wsDir = pathJoin(root, workspace);
    let sessionIds: string[] = [];
    try {
      if (!statSize(wsDir).isDirectory()) continue;
      sessionIds = readDir(wsDir);
    } catch {
      continue;
    }
    for (const id of sessionIds) {
      if (!id.startsWith("session-")) continue;
      const dir = pathJoin(wsDir, id);
      for (const candidate of [
        pathJoin(dir, "session.jsonl.zstd"),
        pathJoin(dir, "session.v4.jsonl.zstd"),
        pathJoin(dir, "session.v4.jsonl"),
      ]) {
        if (!existsSync(candidate)) continue;
        index.set(id, candidate);
        break;
      }
    }
  }
  return index;
}

/** 兜底：workspace.json 不存在/坏了时才扫磁盘。 */
export function scanDiskFallback(limit: number): ScannedSession[] {
  const index = buildSessionFileIndex();
  const out: ScannedSession[] = [];
  for (const [id, file] of index) {
    const title = titleFromSessionFile(file);
    if (!title) continue; // 空壳不列
    let mtimeMs = 0;
    try {
      mtimeMs = statSize(file).mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    out.push({ id, title, workspace: "", mtimeMs });
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, limit);
}

/** 取路径末段。 */
export function basename(input: string): string {
  const parts = String(input).split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : String(input);
}


// ── 模型目录（Web UI 的模型选择器）────────────────────────────
