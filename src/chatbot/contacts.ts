/**
 * 从 chatbot/wechat 主文件拆出的模块：normalizeContacts, findContact, resolveSessionTarget
 *
 * 纯搬移，未改逻辑。
 */







export * from "./types.js";
export * from "../chatbot/memory.js";
export * from "../chatbot/config.js";
import { runtimeDefaults } from "../chatbot/config.js";
import type { ContactEntry } from "./types.js";

export function normalizeContacts(
  raw: Record<string, unknown> | undefined
): Record<string, ContactEntry> {
  const out: Record<string, ContactEntry> = { ...builtinContacts() };
  if (!raw || typeof raw !== "object") return out;
  for (const [alias, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      out[alias] = { keywords: value.map((v) => String(v)) };
    } else if (value && typeof value === "object") {
      const entry = value as { keywords?: unknown; sessionId?: unknown };
      out[alias] = {
        keywords: Array.isArray(entry.keywords) ? entry.keywords.map((v) => String(v)) : [alias],
        ...(typeof entry.sessionId === "string" ? { sessionId: entry.sessionId } : {}),
      };
    }
  }
  return out;
}

/** 按称呼查通讯录条目（含模糊匹配）。 */
export function findContact(
  contacts: Record<string, ContactEntry>,
  name: string
): { alias: string; entry: ContactEntry } | undefined {
  const needle = name.trim();
  if (!needle) return undefined;
  if (contacts[needle]) return { alias: needle, entry: contacts[needle] };
  for (const [alias, entry] of Object.entries(contacts)) {
    if (needle.includes(alias) || alias.includes(needle)) return { alias, entry };
  }
  return undefined;
}

/**
 * 按「用户怎么称呼」找会话。
 * 顺序：序号 → 通讯录别名 → 标题双向包含 → 会话 id 前缀。
 */
export function resolveSessionTarget<T extends { id: unknown }>(
  roots: T[],
  target: string,
  titleOf: (agent: T) => string,
  contacts?: Record<string, ContactEntry>
): { agent?: T; candidates: Array<{ title: string; id: string }> } {
  const needle = target.trim();
  const candidates = roots.map((a) => ({ title: titleOf(a) ?? "(未命名)", id: String(a.id) }));
  if (!needle) return { candidates };

  const asIndex = Number(needle);
  if (Number.isInteger(asIndex) && asIndex >= 1 && asIndex <= roots.length) {
    return { agent: roots[asIndex - 1], candidates };
  }

  const table = normalizeContacts(contacts as Record<string, unknown> | undefined);
  const keywords = new Set<string>();
  for (const [alias, entry] of Object.entries(table)) {
    // 用户说的称呼里含这个别名，或这个别名含他说的话
    if (needle.includes(alias) || alias.includes(needle)) {
      for (const w of entry.keywords) keywords.add(w);
    }
  }
  // 通讯录命中：在标题里找关键字
  if (keywords.size > 0) {
    for (const agent of roots) {
      const title = titleOf(agent) ?? "";
      for (const keyword of keywords) {
        if (title.includes(keyword)) return { agent, candidates };
      }
    }
  }
  // 标题双向包含
  for (const agent of roots) {
    const title = titleOf(agent) ?? "";
    if (title && (title.includes(needle) || needle.includes(title))) return { agent, candidates };
  }
  // 会话 id 前缀
  for (const agent of roots) {
    if (String(agent.id).includes(needle)) return { agent, candidates };
  }
  return { candidates };
}

export /** 一条通讯录：怎么称呼（关键字）+ 他的会话 ID（离线时用来唤醒）。 */
/** 把配置里两种写法（string[] 或 {keywords,sessionId}）都归一化成 ContactEntry。 */
/**
 * 通讯录（原「内置通讯录」）。
 *
 * **不内置任何会话 ID**：硬编码真实会话既不可移植（换机器/重建会话即失效），
 * 也会把开发者的会话拓扑写进公开代码。现在完全由插件配置的 contacts 决定：
 *   contacts = { 显示名: 会话ID }  （Web UI 里填，或写进 cordis.patch.yml 的 gateway.config）
 * 没配任何联系人时返回空表 —— 此时派活只能按会话标题动态匹配。
 */
function builtinContacts(): Record<string, ContactEntry> {
  const out: Record<string, ContactEntry> = {};
  for (const [name, sessionId] of Object.entries(runtimeDefaults.contacts ?? {})) {
    const alias = String(name).trim();
    const id = String(sessionId ?? "").trim();
    if (!alias) continue;
    out[alias] = { keywords: [alias], ...(id ? { sessionId: id } : {}) };
  }
  return out;
}
