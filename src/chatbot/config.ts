/**
 * 聊天模块的配置与运行态读写。
 *
 * 数据只有两处：
 *   - 插件配置（runtimeDefaults）：开关、名字、模型、通讯录 —— 用户可改的都在这里
 *   - 数据目录里的 bot.json：只存当前 bot 的会话 id —— 运行态，不给用户看
 *
 * 为什么不把会话 id 也塞进插件配置：schema 字段会出现在设置界面上，变成
 * 用户可编辑的「假配置」；而它是内部状态，改了就等于让 bot 指向别人的会话。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { join } from "node:path";
import { homedir } from "node:os";
import { botDataRoot } from "../config-api.js";
import type { ChatbotConfig, ContactEntry, RuntimeDefaults } from "./types.js";

export let runtimeDefaults: RuntimeDefaults = {};

export function flag(name: keyof RuntimeDefaults, defaultValue: boolean): boolean {
  const value = runtimeDefaults[name];
  return typeof value === "boolean" ? value : defaultValue;
}

/** 由 index.ts 在 apply 时注入插件配置。 */
export function setRuntimeDefaults(defaults: RuntimeDefaults): void {
  runtimeDefaults = { ...runtimeDefaults, ...defaults };
}

/** 读当前运行时默认值（测试与调试用）。 */
export function getRuntimeDefaults(): RuntimeDefaults {
  return runtimeDefaults;
}

/** 提示词里对使用者的称呼。 */
export function userLabel(): string {
  const label = runtimeDefaults.userLabel?.trim();
  return label && label.length > 0 ? label : "用户";
}

/** bot 数据目录：固定一处，不再由用户配置。 */
export function resolveWorkDir(): string {
  return botDataRoot();
}

/** bot 运行态文件：只存会话 id。 */
export function botStatePath(): string {
  return join(botDataRoot(), "bot.json");
}

/** 读当前 bot 的会话 id；没有或读不动就返回空串（按「还没建 bot」处理）。 */
export function readBotSession(): string {
  try {
    const raw = readFileSync(botStatePath(), "utf-8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as { sessionId?: unknown };
    return typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
  } catch {
    return "";
  }
}

/** 写入当前 bot 的会话 id。 */
export function writeBotSession(sessionId: string): void {
  mkdirSync(resolveWorkDir(), { recursive: true });
  writeFileSync(botStatePath(), `${JSON.stringify({ sessionId }, null, 2)}\n`, "utf-8");
}

/** 清掉当前 bot 的会话 id（人格文件由调用方决定是否一起删）。 */
export function clearBotSession(): void {
  try {
    mkdirSync(resolveWorkDir(), { recursive: true });
    writeFileSync(botStatePath(), `${JSON.stringify({ sessionId: "" }, null, 2)}\n`, "utf-8");
  } catch {
    /* 写不动时读侧也会按空处理，不阻塞 */
  }
}

/**
 * 聊天 bot 是否就绪。
 *
 * 只看开关：数据目录是固定的，用户侧没有第二个条件，所以「未就绪」只可能是
 * 「没开启 bot」这一种情况（提示语也统一按这个说法）。
 */
export function isChatBotReady(config: ChatbotConfig): boolean {
  return config.enabled === true;
}

/** bot 未就绪时给用户看的一句话（各入口共用，避免文案各写各的）。 */
export const CHATBOT_NOT_READY_HINT = "还没开启聊天 Bot：请在插件配置里勾选「启用聊天 Bot」。";

/**
 * 读当前生效配置。
 *
 * 只有插件配置一个来源：以前这里还会读 profile 下的 chatbot.json，字段一多就出现
 * 「界面改了不生效、文件里还有旧值」的双来源打架，整段持久化被删掉。
 */
export function loadChatbotConfig(): ChatbotConfig {
  const live = runtimeDefaults;
  const pick = (value: string | undefined): string | undefined => {
    const text = typeof value === "string" ? value.trim() : "";
    return text.length > 0 ? text : undefined;
  };
  const provider = pick(live.provider);
  const model = pick(live.model);
  const reasoningEffort = pick(live.reasoningEffort);
  const contacts = live.contacts;
  const botTools = Array.isArray(live.botTools)
    ? live.botTools.filter((name): name is string => typeof name === "string" && name.trim().length > 0)
    : undefined;
  return {
    enabled: typeof live.chatEnabled === "boolean" ? live.chatEnabled : false,
    workDir: resolveWorkDir(),
    botName: typeof live.botName === "string" ? live.botName.trim() : "",
    sessionId: readBotSession(),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(contacts && typeof contacts === "object"
      ? { contacts: contacts as unknown as Record<string, string[] | ContactEntry> }
      : {}),
    ...(botTools && botTools.length > 0 ? { botTools } : {}),
  };
}

/** 确保数据目录骨架存在。 */
export function ensureWorkDirs(config: ChatbotConfig): void {
  for (const dir of [
    config.workDir,
    join(config.workDir, "personas"),
    join(config.workDir, "memory"),
    join(config.workDir, "inbox"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

/** profile 目录（扫码凭据落盘用）。 */
export function profileDir(): string {
  const dshHome = process.env.DSH_HOME;
  return dshHome ? join(dshHome, "profiles", "web") : join(homedir(), ".dsh", "profiles", "web");
}

export function sanitizeName(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40) || "notes";
}
