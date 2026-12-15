/**
 * 简易记忆的条目模型与存储层。
 *
 * 设计取向：不引入向量检索，靠「结构化条目 + 精确增删改 + 分级注入」解决问题。
 *   - 条目之间用 § 分隔，每条前面挂程序生成的 [id:8位hex] 与时间戳
 *   - id 让 replace/remove/expand 能精确定位（正文里的相同文字不会误伤）
 *   - 时间戳由程序盖：模型不知道今天几号，让它写只会写错或重复
 *   - 写入前扫提示注入：记忆会进每轮提示词，被污染等于长期劫持
 *   - 写入加文件锁：微信消息与定时任务可能同时写
 */
import { closeSync, existsSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

/** 条目分隔符。 */
export * from "./memory/threat.js";
import { normalizeForCompare, scanThreat } from "./memory/threat.js";

export const ENTRY_DELIMITER = "\n§\n";

/** 锁文件过期时间：超过这个时间的锁视为残留（进程崩溃留下的）。 */
const STALE_LOCK_MS = 10_000;
/** 等锁的最长时间，超时如实报错而不是无限等待。 */
const LOCK_TIMEOUT_MS = 5_000;
/** 等锁时的轮询间隔。 */
const LOCK_RETRY_MS = 25;

/** 一条记忆。 */
export interface MemoryEntry {
  /** 8 位十六进制条目身份，用于精确操作 */
  id: string;
  /** 程序盖的时间戳，形如 YYYY-MM-DD HH:MM；未知时为空串 */
  at: string;
  /** 正文（已剥离 id 与时间戳） */
  text: string;
}

/** 生成新的条目身份。 */
export function genEntryId(): string {
  return randomBytes(4).toString("hex");
}

/** 当前时间戳，形如 YYYY-MM-DD HH:MM。 */
export function nowStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 条目前缀：[id:xxxxxxxx] [时间戳] */
const ENTRY_HEAD = /^\[id:([0-9a-f]{8})\]\s*(?:\[([^\]]+)\]\s*)?/;
/** 模型可能自己写的日期前缀，落盘前要剥掉（时间戳一律程序盖）。 */
const MODEL_DATE_PREFIX = /^\[\d{4}[-/]\d{1,2}[-/]\d{1,2}[^\]]*\]\s*/;

/**
 * 剥离模型手写的日期前缀。
 *
 * 模型不知道当前日期，让它写只会写错；而且程序会盖真时间戳，两套并存会互相矛盾。
 */
export function stripModelDate(text: string): string {
  return String(text ?? "").replace(MODEL_DATE_PREFIX, "").trim();
}

/**
 * 解析一份记忆文件。
 *
 * 兼容三种历史形态，避免用户手改过的文件读不出来：
 *   ① 新格式：[id:xxxxxxxx] [时间戳] 正文 § 条目 § …
 *   ② 只有 § 没有 id：补一个新 id
 *   ③ 完全没有 §（早期逐行记录）：按行拆，跳过空行与 markdown 标题
 */
export function parseEntries(raw: string): MemoryEntry[] {
  const text = String(raw ?? "").replace(/^\uFEFF/, "");
  if (!text.trim()) return [];

  const chunks = text.includes("§") ? text.split(ENTRY_DELIMITER) : text.split(/\r?\n/);
  const out: MemoryEntry[] = [];
  for (const chunk of chunks) {
    const piece = chunk.trim();
    if (!piece) continue;
    // 跳过纯 markdown 标题与模板占位行，它们不是记忆内容
    if (/^#{1,6}\s/.test(piece)) continue;
    if (/^[（(].*[）)]$/.test(piece) && piece.length < 60) continue;

    const head = piece.match(ENTRY_HEAD);
    if (head) {
      out.push({ id: head[1] as string, at: (head[2] ?? "").trim(), text: piece.slice(head[0].length).trim() });
    } else {
      out.push({ id: genEntryId(), at: "", text: piece });
    }
  }
  return out;
}

/** 序列化回文件内容。 */
export function serializeEntries(entries: MemoryEntry[]): string {
  if (entries.length === 0) return "";
  return entries
    .map((e) => {
      const head = `[id:${e.id}]` + (e.at ? ` [${e.at}]` : "");
      return `${head} ${e.text}`.trim();
    })
    .join(ENTRY_DELIMITER);
}

/** 读一份记忆文件；不存在返回空数组。 */
export function readMemoryFile(file: string): MemoryEntry[] {
  if (!existsSync(file)) return [];
  try {
    return parseEntries(readFileSync(file, "utf-8"));
  } catch {
    return [];
  }
}

/** 写一份记忆文件（空数组则清空文件内容）。 */
export function writeMemoryFile(file: string, entries: MemoryEntry[]): void {
  writeFileSync(file, entries.length > 0 ? serializeEntries(entries) + "\n" : "", "utf-8");
}

/** 睡眠。 */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 该锁是否已残留（持锁进程崩了）。 */
function isStaleLock(lockPath: string): boolean {
  try {
    const age = Date.now() - statSync(lockPath).mtimeMs;
    return age > STALE_LOCK_MS;
  } catch {
    return false;
  }
}

/**
 * 在一个目录上取排他写锁。
 *
 * 为什么要锁：微信消息处理和定时任务可能同时往同一份记忆里写，
 * 两边各自「读-改-写」会互相覆盖，丢条目。
 */
export async function withLock<T>(dir: string, fn: () => Promise<T> | T): Promise<T> {
  const lockPath = join(dir, ".memory.lock");
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let fd: number | undefined;
  for (;;) {
    try {
      fd = openSync(lockPath, "wx");
      break;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code !== "EEXIST") throw err;
      if (isStaleLock(lockPath)) {
        try {
          unlinkSync(lockPath);
        } catch {
          /* 别人刚好删了也无所谓 */
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error("记忆文件正被其他任务写入，请稍后重试");
      }
      await sleep(LOCK_RETRY_MS);
    }
  }
  try {
    return await fn();
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      unlinkSync(lockPath);
    } catch {
      /* ignore */
    }
  }
}

export interface AddResult {
  ok: boolean;
  duplicate?: boolean;
  entry?: MemoryEntry;
  message?: string;
}

/**
 * 追加一条记忆（自动盖 id 与时间戳、去重、注入扫描）。
 *
 * @param file 目标记忆文件
 * @param text 内容
 * @param lockDir 取锁用的目录（通常是与文件同级的记忆目录）
 */
export async function addEntry(file: string, text: string, lockDir: string): Promise<AddResult> {
  const body = stripModelDate(text);
  if (!body) return { ok: false, message: "内容为空" };
  const threat = scanThreat(body);
  if (threat) return { ok: false, message: threat };

  return withLock(lockDir, () => {
    const entries = readMemoryFile(file);
    const target = normalizeForCompare({ id: "", at: "", text: body });
    if (entries.some((e) => normalizeForCompare(e) === target)) {
      return { ok: true, duplicate: true, message: "这条记忆已经记过了，没有重复写入" };
    }
    const entry: MemoryEntry = { id: genEntryId(), at: nowStamp(), text: body };
    writeMemoryFile(file, [...entries, entry]);
    return { ok: true, entry };
  });
}

/**
 * 用唯一子串定位并替换一整条记忆（保留原 id，替换不换身份）。
 *
 * @param match 唯一标识旧条目的片段；命中多条会如实报歧义而不是乱改
 */
export async function replaceEntry(file: string, match: string, text: string, lockDir: string): Promise<AddResult> {
  const needle = String(match ?? "").trim();
  const body = stripModelDate(text);
  if (!needle) return { ok: false, message: "需要提供用于定位旧条目的片段（match）" };
  if (!body) return { ok: false, message: "新内容为空" };
  const threat = scanThreat(body);
  if (threat) return { ok: false, message: threat };

  return withLock(lockDir, () => {
    const entries = readMemoryFile(file);
    const hits = entries.filter((e) => e.text.includes(needle));
    if (hits.length === 0) return { ok: false, message: `没有找到包含「${needle}」的记忆` };
    if (hits.length > 1) {
      return { ok: false, message: `有 ${hits.length} 条记忆都包含「${needle}」，请给更长的片段定位` };
    }
    const target = hits[0] as MemoryEntry;
    const next = entries.map((e) =>
      e.id === target.id ? { id: e.id, at: nowStamp(), text: body } : e
    );
    writeMemoryFile(file, next);
    return { ok: true, entry: { id: target.id, at: nowStamp(), text: body } };
  });
}

/** 用唯一子串定位并删除一条记忆。 */
export async function removeEntry(file: string, match: string, lockDir: string): Promise<AddResult> {
  const needle = String(match ?? "").trim();
  if (!needle) return { ok: false, message: "需要提供用于定位的片段（match）" };

  return withLock(lockDir, () => {
    const entries = readMemoryFile(file);
    const hits = entries.filter((e) => e.text.includes(needle));
    if (hits.length === 0) return { ok: false, message: `没有找到包含「${needle}」的记忆` };
    if (hits.length > 1) {
      return { ok: false, message: `有 ${hits.length} 条记忆都包含「${needle}」，请给更长的片段定位` };
    }
    const target = hits[0] as MemoryEntry;
    writeMemoryFile(file, entries.filter((e) => e.id !== target.id));
    return { ok: true, entry: target };
  });
}

/** 按条目身份替换正文（保留 id，只刷新时间戳）。 */
export async function updateEntryById(file: string, id: string, text: string, lockDir: string): Promise<AddResult> {
  const body = stripModelDate(text);
  if (!body) return { ok: false, message: "新内容为空" };
  const threat = scanThreat(body);
  if (threat) return { ok: false, message: threat };
  return withLock(lockDir, () => {
    const entries = readMemoryFile(file);
    if (!entries.some((entry) => entry.id === id)) {
      return { ok: false, message: `没有找到条目 ${id}` };
    }
    const next = entries.map((entry) => (entry.id === id ? { id, at: nowStamp(), text: body } : entry));
    writeMemoryFile(file, next);
    return { ok: true, entry: { id, at: nowStamp(), text: body } };
  });
}

/** 按条目身份删除。 */
export async function deleteEntryById(file: string, id: string, lockDir: string): Promise<AddResult> {
  return withLock(lockDir, () => {
    const entries = readMemoryFile(file);
    const target = entries.find((entry) => entry.id === id);
    if (!target) return { ok: false, message: `没有找到条目 ${id}` };
    writeMemoryFile(file, entries.filter((entry) => entry.id !== id));
    return { ok: true, entry: target };
  });
}

/** 记忆分类目录：给模型一个「我有哪些记忆」的索引，避免盲目检索。 */
export interface MemoryCategory {
  /** 分类名（文件名去掉扩展名） */
  tag: string;
  /** 条目数 */
  count: number;
  /** 最近一条的正文摘要 */
  latest: string;
}

/**
 * 列出某个记忆目录下的分类。
 *
 * @param memoryDir memory/ 目录
 * @param limit 每个分类摘要截断长度
 */
export function listCategories(memoryDir: string, limit = 40): MemoryCategory[] {
  if (!existsSync(memoryDir)) return [];
  let files: string[] = [];
  try {
    files = readdirSync(memoryDir);
  } catch {
    return [];
  }
  const out: MemoryCategory[] = [];
  for (const name of files) {
    if (!name.endsWith(".md") || name.startsWith(".")) continue;
    const entries = readMemoryFile(join(memoryDir, name));
    if (entries.length === 0) continue;
    const last = entries[entries.length - 1] as MemoryEntry;
    const latest = last.text.length > limit ? `${last.text.slice(0, limit)}…` : last.text;
    out.push({ tag: name.replace(/\.md$/, ""), count: entries.length, latest });
  }
  return out.sort((a, b) => b.count - a.count);
}
