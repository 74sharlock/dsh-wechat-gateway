/**
 * 判断当前聊天模型能不能读图。
 *
 * 为什么要单独查：平台对「只接收文字」的模型不报错，而是把图片静默投影成占位文字
 * 再发出去（dsh-llm 的 projectImagesForTextModel）。用户以为图发出去了，bot 却回
 * 「我看不到图片」——网关必须在发图之前把这件事说清楚。
 *
 * 查的是**本地声明的模型能力**（inputModalities），不发任何网络请求：
 * 适配器解析模型信息时直接读配置里每个模型的声明，没声明才默认 ["text"]。
 * 结果按 provider|model 缓存，避免每张图都重复解析一遍。
 */
import type { Context } from "@deepseek-ai/cordis";
import { loadChatbotConfig } from "./config.js";

/** true 能读图 / false 只接收文字 / undefined 问不到（此时不打扰用户）。 */
export type ImageCapability = boolean | undefined;

interface ModelCapabilitySource {
  resolveModel?: (
    provider: string,
    model: string
  ) => Promise<{ inputModalities?: readonly string[] } | undefined>;
  listModels?: (provider: string) => Promise<ReadonlyArray<{ id?: string; inputModalities?: readonly string[] }>>;
}

/** provider|model → 结果；能力只在换模型/改配置时变，缓存 5 分钟足够。 */
const cache = new Map<string, { at: number; value: ImageCapability }>();
const CACHE_MS = 5 * 60 * 1000;

/** 从模型声明里读「能不能看图」；没有声明视为未知。 */
function fromModalities(modalities: readonly string[] | undefined): ImageCapability {
  if (!modalities) return undefined;
  return modalities.includes("image");
}

async function lookup(llm: ModelCapabilitySource, provider: string, model: string): Promise<ImageCapability> {
  // resolveModel 是「这个具体模型的能力」，与平台判断是否降级图片用的是同一份数据
  if (typeof llm.resolveModel === "function") {
    try {
      const resolved = await llm.resolveModel(provider, model);
      const value = fromModalities(resolved?.inputModalities);
      if (value !== undefined) return value;
    } catch {
      /* 解析不到就退到目录查询 */
    }
  }
  if (typeof llm.listModels === "function") {
    try {
      const models = await llm.listModels(provider);
      const found = models.find((item) => String(item.id ?? "") === model);
      return fromModalities(found?.inputModalities);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** 查当前聊天模型是否支持图片输入。 */
export async function chatModelAcceptsImages(
  ctx: Context,
  override: { provider?: string; model?: string } = {}
): Promise<ImageCapability> {
  const config = loadChatbotConfig();
  const provider = (override.provider ?? config.provider ?? "").trim();
  const model = (override.model ?? config.model ?? "").trim();
  if (provider.length === 0 || model.length === 0) return undefined;

  const key = `${provider}|${model}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const llm = (ctx as unknown as { get?: (name: string) => unknown }).get?.("llm") as
    | ModelCapabilitySource
    | undefined;
  if (!llm) return undefined;

  const value = await lookup(llm, provider, model);
  cache.set(key, { at: Date.now(), value });
  return value;
}
