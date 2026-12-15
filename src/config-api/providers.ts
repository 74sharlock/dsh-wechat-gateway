/** 收集可用的 provider：线上注册的 + profile 配置里写死的，去重保序。 */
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


import { join as pathJoin } from "node:path";
import { dshHome } from "./bot-dir.js";

/** 一个 provider 的模型清单。 */
export interface ProviderModels {
  provider: string;
  models: Array<{ id: string; name: string; description?: string }>;
  error?: string;
}

/** 从 profile 的 cordis.patch.yml 里粗提取 providers: 块下的键。 */
export function readProvidersFromProfile(): string[] {
  const file = pathJoin(dshHome(), "profiles", "web", "cordis.patch.yml");
  if (!existsSync(file)) return [];
  let text = "";
  try {
    text = readFileSync(file, "utf-8");
  } catch {
    return [];
  }
  const out: string[] = [];
  let inBlock = false;
  let baseIndent = -1;
  for (const line of text.split(String.fromCharCode(10))) {
    const trimmed = line.trim();
    if (/^providers:\s*$/.test(trimmed)) {
      inBlock = true;
      baseIndent = line.length - line.trimStart().length;
      continue;
    }
    if (!inBlock) continue;
    if (!trimmed) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= baseIndent) {
      inBlock = false;
      continue;
    }
    const match = line.match(/^\s+([A-Za-z0-9_-]+):\s*$/);
    if (match) out.push(match[1]);
  }
  return out;
}

/** 收集候选 provider（去重保序）。 */
export function collectProviders(liveProviders: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (value: string) => {
    const id = String(value || "").trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  for (const p of liveProviders) push(p);
  for (const p of readProvidersFromProfile()) push(p);
  // 不写死任何供应商：用户一个都没配，就是还没配，界面留空让他自己去配。
  return out;
}
