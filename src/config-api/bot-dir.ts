/** bot 目录结构、人格文件读写、文件名安全化。 */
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

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";


/** DSH 主目录。 */
export function dshHome(): string {
  const fromEnv = process.env.DSH_HOME?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : join(homedir(), ".dsh");
}

/** 默认 bot 工作目录（配置留空时用）。 */
/**
 * bot 数据根：`<DSH_HOME>/dsh-wechat-gateway-bots/wechat/`。
 *
 * 名字刻意与插件包名分开（`-bots/wechat`）：让人一眼看出这是网关的 bot 数据，
 * 卸载或删插件目录时不会连带删掉人格与记忆。
 */
export function botDataRoot(): string {
  return join(dshHome(), "dsh-wechat-gateway-bots", "wechat");
}

/** @deprecated 兼容旧调用点；等价于 {@link botDataRoot}。 */
export function defaultBotDir(): string {
  return botDataRoot();
}

/** bot 目录下的标准结构（保存配置时按需创建）。 */
export const BOT_LAYOUT = [
  { path: "personas", kind: "dir", desc: "人格文件（<名字>.md），一个文件一个人格" },
  { path: "memory", kind: "dir", desc: "长期记忆碎片（recall 时按需读取）" },
  { path: "inbox", kind: "dir", desc: "收到的图片/语音存档" },
  { path: "MEMORY.md", kind: "file", desc: "总记忆（每一轮都会注入，只放最重要的）" },
] as const;

/** 确保 bot 目录结构存在，返回创建了哪些东西。 */
export function ensureBotLayout(dir: string): { created: string[]; dir: string } {
  const created: string[] = [];
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    created.push(dir);
  }
  for (const item of BOT_LAYOUT) {
    const target = join(dir, item.path);
    if (existsSync(target)) continue;
    if (item.kind === "dir") mkdirSync(target, { recursive: true });
    else writeFileSync(target, `# 总记忆\n\n（这里放最重要的、每一轮都要知道的事）\n`, "utf-8");
    created.push(item.path);
  }
  return { created, dir };
}

/** 人格文件的完整路径：文件名取会话 id（改名不动文件）。 */
export function personaFilePath(dir: string, sessionId: string): string {
  return pathJoin(dir, "personas", `${sanitizeName(sessionId)}.md`);
}

/** 读人格文件正文（不存在返回空串）。 */
export function readPersona(dir: string, sessionId: string): string {
  const file = personaFilePath(dir, sessionId);
  if (!existsSync(file)) return "";
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return "";
  }
}

/** 写人格文件正文。 */
export function writePersona(dir: string, sessionId: string, content: string): string {
  const personasDir = join(dir, "personas");
  if (!existsSync(personasDir)) mkdirSync(personasDir, { recursive: true });
  const file = personaFilePath(dir, sessionId);
  writeFileSync(file, content, "utf-8");
  return file;
}

/** 目录名/文件名安全化（与 chatbot.ts 的 sanitizeName 同规则）。 */
export function sanitizeName(name: string): string {
  return (
    name
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "bot"
  );
}

/** 列目录里的文件（给 UI 展示 bot 目录内容用）。 */
export function listDir(dir: string): Array<{ name: string; kind: "file" | "dir"; size: number }> {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .slice(0, 200)
      .map((name) => {
        const full = join(dir, name);
        try {
          const st = statSync(full);
          return { name, kind: st.isDirectory() ? ("dir" as const) : ("file" as const), size: st.size };
        } catch {
          return { name, kind: "file" as const, size: 0 };
        }
      });
  } catch {
    return [];
  }
}


// ── 会话扫描（通讯录要列全：含离线会话）──────────────────────────────


import { join as pathJoin } from "node:path";

