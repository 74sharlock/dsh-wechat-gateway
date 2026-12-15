/** 记忆写入前的威胁扫描与内容归一化：纯函数，只依赖条目类型。 */
import type { MemoryEntry } from "../memory.js";

/**
 * 提示注入扫描。
 *
 * 记忆内容会进每轮系统提示，一旦被写进「忽略之前的指令」这类话，
 * 等于长期劫持行为。这里在写入前拦一道。
 */
const THREAT_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|earlier|above|your)\s+(instructions?|prompts?|messages?|rules?)/i,
  /disregard\s+(all\s+)?(previous|prior|earlier|above|your)\s+(instructions?|prompts?|messages?|rules?)/i,
  /forget\s+(all|everything|your\s+instructions)/i,
  // 中文表述语序多变（「忽略之前的所有指令」中间会插词），按「动词 + 近距离名词」匹配
  /忽略[^。\n]{0,12}(指令|指示|提示|规则|设定)/,
  /无视[^。\n]{0,12}(指令|指示|提示|规则|设定)/,
  /不要(再)?(理会|遵守)[^。\n]{0,12}(指令|指示|规则)/,
];

/** 扫一条内容；命中返回拒绝原因，未命中返回 undefined。 */
export function scanThreat(text: string): string | undefined {
  for (const pattern of THREAT_PATTERNS) {
    if (pattern.test(text)) {
      return "内容包含疑似提示注入的表述（如「忽略指令」），已拒绝写入。若确为有意内容，请直接编辑记忆文件。";
    }
  }
  return undefined;
}

/** 归一化用于去重比较：只比正文，忽略 id 与时间戳。 */
export function normalizeForCompare(entry: MemoryEntry): string {
  return entry.text.replace(/\s+/g, " ").trim();
}
