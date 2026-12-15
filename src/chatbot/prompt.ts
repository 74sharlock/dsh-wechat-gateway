/**
 * 从 chatbot/wechat 主文件拆出的模块：segmentPolicy, segmentInstruction, buildMemoryBlock, buildChatPromptPrefix
 *
 * 纯搬移，未改逻辑。
 */
import { readFileSync } from "node:fs";


import { listCategories, readMemoryFile } from "../memory.js";





export * from "./types.js";
export * from "../chatbot/memory.js";
export * from "../chatbot/config.js";
import { flag, runtimeDefaults } from "../chatbot/config.js";
import { CORE_MEMORY_MAX_BYTES, coreMemoryPath, MEMORY_FULL_INJECT_MAX_CHARS, MEMORY_FULL_INJECT_MAX_ENTRIES, MEMORY_SUMMARY_CHARS, memoryDir } from "../chatbot/memory.js";
export * from "../chatbot/contacts.js";
import type { ChatbotConfig } from "./types.js";
import { activeBotEntry } from "./bot.js";

/** 读分段策略。 */
export function segmentPolicy(): string {
  const value = runtimeDefaults.segments;
  return typeof value === "string" && value.length > 0 ? value : "2-4";
}

/**
 * 把分段策略翻译成给模型的自然语言要求。
 *
 * 为什么要每轮注入而不是写进人格文件：人格文件是静态的，用户改「回复分段」
 * 配置不会触发它重写，配置就永远不生效。放进每轮提示词前缀，改完下一轮立刻生效。
 */
export function segmentInstruction(): string {
  switch (segmentPolicy()) {
    case "1":
      return "把要说的话合成一条消息发出去（可以稍长一些）。";
    case "2":
      return "最多分成 2 条消息发，每条只说一层意思。";
    case "3":
      return "最多分成 3 条消息发，每条只说一层意思。";
    case "unlimited":
      return "想分几条就分几条，但每条都必须短，别把话说满。";
    case "2-4":
    default:
      return "分成 2~4 条依次发，不要憋成一整段长文。";
  }
}

/**
 * 构造本轮的「记忆」注入块。
 *
 * 为什么不无脑注入全文：核心记忆会一直长，全文注入迟早吃满上下文预算。
 * 所以条目多/长的时候只注入摘要（带条目 id），模型需要细节时自己 recall(id) 展开。
 *
 * 分类记忆（memory/*.md）从不注入内容，只注入目录 —— 让模型知道「有什么」，
 * 再按 tag 定点取，比让它在全库盲目子串搜索准得多。
 *
 * @returns 注入块；空串表示本轮不注入（记忆开关关闭，或根本没有记忆）
 */
export function buildMemoryBlock(config: ChatbotConfig): string {
  // 记忆开关真正生效：关掉就一个字都不注入
  if (!flag("memory", true)) return "";

  const blocks: string[] = [];
  const mode = runtimeDefaults.memoryMode === "full" ? "full" : "auto";

  // ① 核心记忆
  const entries = readMemoryFile(coreMemoryPath(config));
  if (entries.length > 0) {
    const totalChars = entries.reduce((sum, entry) => sum + entry.text.length, 0);
    const useFull =
      mode === "full" ||
      (entries.length <= MEMORY_FULL_INJECT_MAX_ENTRIES && totalChars <= MEMORY_FULL_INJECT_MAX_CHARS);

    if (useFull) {
      const text = entries.map((entry) => `- ${entry.text}`).join("\n");
      const capped =
        text.length > CORE_MEMORY_MAX_BYTES
          ? `${text.slice(0, CORE_MEMORY_MAX_BYTES)}\n…（核心记忆过长已截断）`
          : text;
      blocks.push(`【你的核心记忆（每轮都带上）】\n${capped}`);
    } else {
      const lines = entries.map((entry) => {
        const summary =
          entry.text.length > MEMORY_SUMMARY_CHARS
            ? `${entry.text.slice(0, MEMORY_SUMMARY_CHARS)}…`
            : entry.text;
        return `- [${entry.id}] ${summary}`;
      });
      blocks.push(
        `【你的核心记忆】（共 ${entries.length} 条，这里只给摘要；` +
          `要全文就 recall(id="条目id")）\n${lines.join("\n")}`
      );
    }
  }

  // ② 分类记忆目录（不含正文）
  const categories = listCategories(memoryDir(config));
  if (categories.length > 0) {
    const lines = categories.map(
      (category) => `- ${category.tag}：${category.count} 条（最近：${category.latest}）`
    );
    blocks.push(
      `【你的记忆分类】（正文不注入，需要时用 recall(tag="分类名") 查）\n${lines.join("\n")}`
    );
  }

  return blocks.join("\n\n");
}

export function buildChatPromptPrefix(config: ChatbotConfig): string {
  const bot = activeBotEntry(config);
  const parts: string[] = [];
  if (bot) {
    let persona = "";
    try {
      persona = readFileSync(bot.personaFile, "utf-8").trim();
    } catch {
      persona = "";
    }
    // 名字与人格分两段注入：名字来自插件配置，人格是用户自己写的文件内容。
    // 用户在人格里另起名字也不影响称呼——两边互不覆盖。
    const head: string[] = [];
    if (bot.name) head.push(`[ 你的名字 ]\n${bot.name}`);
    head.push(`[ 你的人格 ]\n${persona || "（用户还没有填写人格，按普通助手处理）"}`);
    parts.push(head.join("\n"));
  }
  // 「其他追加」放记忆与运行期要求：它们不是人格，用户改配置后下一轮就该生效
  const extra: string[] = [];
  const memoryBlock = buildMemoryBlock(config);
  if (memoryBlock) extra.push(memoryBlock);
  extra.push(`【回复分段要求】${segmentInstruction()}`);
  parts.push(`[ 其他追加的内容 ]\n${extra.join("\n\n")}`);
  return parts.join("\n\n");
}
