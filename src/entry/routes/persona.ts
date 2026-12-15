/** 人格端点：读写人格文件、模型选择器的数据源。 */
/**
 * Web UI 配置接口的全部端点：配置读写、会话列表、人格、模型、目录选择、扫码登录。
 *
 * 依赖注入约定：ctx / gatewayConfig / readLiveConfig 引用不变，直接传值；
 * bridge 与 config 会在客户端重新绑定后变化，用 get/set 成对取值器读写当前值。
 */
/**
 * 微信通道网关：把微信接入 DSH。
 *
 * 收：长轮询 iLink getupdates，把消息投给绑定的 DSH 会话或聊天 bot；
 * 发：注册 wechat_send 工具，让会话能把结果发回微信；
 * 配：Web UI 配置卡片 + 扫码绑定，凭据落在 wechat.json。
 */










import { CONFIG_API_BASE, jsonResponse, collectProviders, personaFilePath, readPersona } from "../../config-api.js";



import { describeError } from "../../entry/helpers.js";


import type { RouteCtx, RouteHandler } from "./ctx.js";
import { rootsOf } from "../../session-info.js";

export function makePersonaRoutes(
  rc: RouteCtx,
): Array<[string, RouteHandler]> {
  const { deps, currentConfig, botDir, currentBot, wrap } = rc;

  const personaHandler = wrap(async (req, res) => {
    if (req.method !== "GET") {
      jsonResponse(res, 405, { error: "method not allowed（GET）；写人格用 POST /bot" });
      return;
    }
    const bot = currentBot();
    const dir = botDir();
    const name = String(currentConfig().botName ?? "").trim();
    const sessionId = String(bot?.sessionId ?? "");
    jsonResponse(res, 200, {
      name,
      content: sessionId ? readPersona(dir, sessionId) : "",
      path: sessionId ? personaFilePath(dir, sessionId) : "",
    });
  });

  // ── models：模型选择器的数据源 ─────────────────────────
  // 缓存 60 秒：listModels 会真的去问 adapter（可能发网络请求），不能每次开页面都打一遍。
  let modelsCache: { at: number; data: unknown } | undefined;
  const modelsHandler = wrap(async (req, res) => {
    if (req.method !== "GET") {
      jsonResponse(res, 405, { error: "method not allowed（GET）" });
      return;
    }
    if (modelsCache && Date.now() - modelsCache.at < 60_000) {
      jsonResponse(res, 200, modelsCache.data);
      return;
    }

    const llm = (deps.ctx as unknown as { get?: (n: string) => unknown }).get?.("llm") as
      | {
          listModels?: (
            provider: string
          ) => Promise<Array<{ id?: string; name?: string; description?: string; inputModalities?: readonly string[] }>>;
        }
      | undefined;
    if (!llm || typeof llm.listModels !== "function") {
      jsonResponse(res, 503, { error: "当前宿主没有可用的 llm 服务，请手动填写 provider/model" });
      return;
    }

    // 当前活着的会话在用什么 provider（作为首选）
    const liveProviders: string[] = [];
    try {
      for (const agent of rootsOf(deps.ctx)) {
        const provider = (agent as unknown as { options?: { provider?: string } }).options?.provider;
        if (provider) liveProviders.push(String(provider));
      }
    } catch {
      /* 拿不到就只靠配置 */
    }

    const providers = collectProviders(liveProviders).slice(0, 12); // 上限 12 个，避免拖太久
    const result: Array<{
      provider: string;
      models: Array<{ id: string; name: string; description?: string; inputModalities?: string[] }>;
      error?: string;
    }> = [];
    for (const provider of providers) {
      try {
        const models = await Promise.race([
          llm.listModels(provider),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
        ]);
        result.push({
          provider,
          models: (models ?? [])
            .map((m) => ({
              id: String(m?.id ?? ""),
              name: String(m?.name ?? m?.id ?? ""),
              ...(m?.description ? { description: String(m.description) } : {}),
              // 模态透出去：界面据此标「能读图」，也方便排查模型能力到底报没报上来
              ...(Array.isArray(m?.inputModalities) && m.inputModalities.length > 0
                ? { inputModalities: m.inputModalities.map((x: unknown) => String(x)) }
                : {}),
            }))
            .filter((m) => m.id.length > 0),
        });
      } catch (err) {
        result.push({ provider, models: [], error: describeError(err) });
      }
    }

    const data = {
      providers: result,
      current: { provider: currentConfig().chatProvider, model: currentConfig().chatModel },
    };
    modelsCache = { at: Date.now(), data };
    jsonResponse(res, 200, data);
  });


  return [
    [`${CONFIG_API_BASE}/persona`, personaHandler],
    [`${CONFIG_API_BASE}/models`, modelsHandler],
  ];
}
