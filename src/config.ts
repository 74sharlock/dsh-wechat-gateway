/**
 * 配置加载：从 wechat.json 读微信通道凭据。
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { WechatConfig } from "./types.js";

/**
 * 从 wechat.json 读微信（iLink）通道配置。
 * Returns undefined when wechat.json is absent (WeChat channel disabled).
 */
export function loadWechatConfig(explicitPath?: string): WechatConfig | undefined {
  // 查找顺序的关键约束：**一旦显式指定了路径，就只认那一个**。
  //
  // 曾经的写法是「$DSH_HOME 下的 + ~/.dsh 下的 + .files 下的」全都试一遍，
  // 于是同一台机器上起第二个实例时，只要它自己没配凭据，就会静默读到第一个实例的
  // wechat.json → 两个进程轮询同一个 bot，消息被随机抢走且两边都不报错。
  // 隔离环境的正确做法是「显式路径 > DSH_HOME 路径 > 默认家目录路径」，不是全部兜底。
  const trimmed = explicitPath?.trim();
  const candidates: string[] = trimmed && trimmed.length > 0
    ? [trimmed]
    : [
        process.env.DSH_WECHAT_CONFIG,
        process.env.DSH_HOME ? join(process.env.DSH_HOME, "profiles", "web", "wechat.json") : undefined,
        // 只有在没有 DSH_HOME 时才回落到家目录，避免跨环境串凭据
        process.env.DSH_HOME ? undefined : join(homedir(), ".dsh", "profiles", "web", "wechat.json"),
        ".files/wechat.json",
        join(process.cwd(), ".files", "wechat.json"),
      ].filter(Boolean) as string[];

  let raw: string | undefined;
  let loadedPath: string | undefined;
  for (const p of candidates) {
    try {
      raw = readFileSync(p, "utf-8");
      loadedPath = p;
      break;
    } catch {
      // try next
    }
  }
  if (!raw || !loadedPath) {
    console.log("[gateway] wechat.json not found, WeChat channel disabled");
    return undefined;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    console.warn(`[gateway] failed to parse ${loadedPath}, WeChat channel disabled`);
    return undefined;
  }

  const token = (parsed.botToken as string) ?? (parsed.token as string);
  const botId = (parsed.botId as string) ?? (parsed.ilink_bot_id as string);
  const userId = (parsed.userId as string) ?? (parsed.ilink_user_id as string);
  const baseUrl = (parsed.baseUrl as string) ?? (parsed.baseurl as string);

  if (!token || !baseUrl) {
    console.warn(`[gateway] wechat.json missing botToken/baseUrl, WeChat channel disabled`);
    return undefined;
  }

  return {
    botToken: token,
    botId: botId ?? "",
    userId: userId ?? "",
    baseUrl,
    configPath: loadedPath,
    ilinkAppId: "bot",
    ilinkAppClientVersion: 132102,
  };
}