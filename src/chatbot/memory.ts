import { ensureWorkDirs, sanitizeName } from "./config.js";
/**
 * 从 chatbot/wechat 主文件拆出的模块：coreMemoryPath, memoryDir, readCoreMemory, appendMemory, recallMemory, locateMemoryEntry
 *
 * 纯搬移，未改逻辑。
 */
import { existsSync, readdirSync } from "node:fs";

import { join } from "node:path";

import { addEntry, readMemoryFile } from "../memory.js";





export * from "./types.js";
import type { ChatbotConfig } from "./types.js";

export function coreMemoryPath(config: ChatbotConfig): string {
  return join(config.workDir, "MEMORY.md");
}

export function memoryDir(config: ChatbotConfig): string {
  return join(config.workDir, "memory");
}

/** 读总记忆全文（每轮注入用）；文件不存在返回空串。 */
export function readCoreMemory(config: ChatbotConfig): string {
  const entries = readMemoryFile(coreMemoryPath(config));
  if (entries.length === 0) return "";
  const text = entries.map((entry) => `- ${entry.text}`).join("\n");
  return text.length > CORE_MEMORY_MAX_BYTES
    ? `${text.slice(0, CORE_MEMORY_MAX_BYTES)}\n…（总记忆超长已截断）`
    : text;
}

/**
 * 写记忆：core=true → MEMORY.md（总本）；否则 → memory/<tag>.md。
 *
 * 走 memory 模块：自动盖 id 与时间戳、完全相同的内容不重复写、写入前扫提示注入。
 */
export async function appendMemory(
  config: ChatbotConfig,
  text: string,
  opts: { core?: boolean; tag?: string } = {}
): Promise<{ file: string; core: boolean; saved: boolean; duplicate?: boolean; message?: string }> {
  ensureWorkDirs(config);
  const core = opts.core === true;
  const file = core
    ? coreMemoryPath(config)
    : join(memoryDir(config), `${sanitizeName(opts.tag || "notes")}.md`);
  const result = await addEntry(file, text, config.workDir);
  return { file, core, saved: result.ok, duplicate: result.duplicate, message: result.message };
}

/**
 * 检索记忆。
 *
 * 三种取法，按精确度从高到低：
 *   id      按条目身份精确取（摘要注入后展开全文用）
 *   tag     只在该分类文件里找（比全库扫准）
 *   keyword 跨文件子串匹配（最后兜底）
 */
export function recallMemory(
  config: ChatbotConfig,
  query: { keyword?: string; tag?: string; id?: string } | string,
  limit = 8
): string {
  const q = typeof query === "string" ? { keyword: query } : query || {};
  const dir = memoryDir(config);
  const coreFile = coreMemoryPath(config);

  // 候选文件：指定 tag 就只读那一个；否则总记忆 + 全部分类
  const candidates: Array<{ name: string; path: string }> = [];
  if (q.tag) {
    candidates.push({ name: `memory/${sanitizeName(q.tag)}.md`, path: join(dir, `${sanitizeName(q.tag)}.md`) });
  } else {
    candidates.push({ name: "MEMORY.md", path: coreFile });
    if (existsSync(dir)) {
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".md") || f.startsWith(".")) continue;
        candidates.push({ name: `memory/${f}`, path: join(dir, f) });
      }
    }
  }

  const needle = (q.keyword ?? "").trim().toLowerCase();
  const wantId = (q.id ?? "").trim().toLowerCase();
  const hits: string[] = [];
  for (const file of candidates) {
    for (const entry of readMemoryFile(file.path)) {
      if (wantId) {
        if (entry.id !== wantId) continue;
      } else if (needle && !entry.text.toLowerCase().includes(needle)) {
        continue;
      }
      hits.push(`${file.name} [${entry.id}]${entry.at ? ` [${entry.at}]` : ""}: ${entry.text}`);
      if (hits.length >= limit) break;
    }
    if (hits.length >= limit) break;
  }
  return hits.join("\n");
}

/**
 * 给聊天 agent 的消息加前缀：**人格设定正文** + 总记忆。
 *
 * ⚠️ 必须注入正文而不是只给路径：极简人格没有文件系统工具，读不了路径 ——
 * 只写路径的话人格设定根本不生效。
 */
/**
 * 跨所有记忆文件按片段定位唯一一条。
 *
 * 不给模型增加「你得先知道记在哪个文件」的负担：核心与全部分类一起搜，
 * 命中唯一才允许改，命中多条让模型给更长的片段。
 */
export function locateMemoryEntry(
  config: ChatbotConfig,
  match: string
): { file: string; id: string; text: string } | { error: string } {
  const needle = String(match ?? "").trim();
  if (!needle) return { error: "需要提供用于定位旧条目的片段（match）" };
  const files: string[] = [coreMemoryPath(config)];
  const dir = memoryDir(config);
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".md") || name.startsWith(".")) continue;
      files.push(join(dir, name));
    }
  }
  const hits: Array<{ file: string; id: string; text: string }> = [];
  for (const file of files) {
    for (const entry of readMemoryFile(file)) {
      if (entry.text.includes(needle)) hits.push({ file, id: entry.id, text: entry.text });
    }
  }
  if (hits.length === 0) return { error: `没有找到包含「${needle}」的记忆` };
  if (hits.length > 1) return { error: `有 ${hits.length} 条记忆都包含「${needle}」，请给更长的片段定位` };
  return hits[0] as { file: string; id: string; text: string };
}

export /** 总记忆每轮注入的硬上限，超了截断（保持"精简、只放最重要的"） */
const CORE_MEMORY_MAX_BYTES = 6000;

export /** 核心记忆全量注入的阈值：条目数与总字符都在这个范围内就直接全量，否则改摘要。 */
const MEMORY_FULL_INJECT_MAX_ENTRIES = 3;

export const MEMORY_FULL_INJECT_MAX_CHARS = 1500;

export /** 摘要注入时每条截断的字符数。 */
const MEMORY_SUMMARY_CHARS = 40;
