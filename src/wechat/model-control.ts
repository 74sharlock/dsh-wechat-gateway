




import type { Agent } from "@deepseek-ai/dsh-agent";





import type { WechatBridge } from "./bridge.js";

/**
 * 访问宿主的 LLM 服务面（弱类型，避免对宿主包产生硬依赖）。
 */
export function llmRuntime(this: WechatBridge): {
  listProviders: () => Array<{ id: string; name: string }>;
  listModels: (provider: string) => Promise<Array<{ id: string; name?: string; description?: string }>>;
} | null {
  const ctx = this.ctx as unknown as { llm?: {
    listProviders: () => Array<{ id: string; name: string }>;
    listModels: (provider: string) => Promise<Array<{ id: string; name?: string; description?: string }>>;
  } };
  return ctx.llm ?? null;
}

/** List all available models grouped by provider, one per line. */
export async function listModels(this: WechatBridge): Promise<string> {
  const llm = llmRuntime.call(this);
  if (!llm) return "LLM 服务不可用。";
  try {
    const providers = llm.listProviders();
    if (providers.length === 0) return "没有已注册的 provider。";
    const lines: string[] = [];
    for (const p of providers) {
      lines.push(`📍 ${p.name || p.id} (${p.id})`);
      try {
        const models = await llm.listModels(p.id);
        if (models.length === 0) {
          lines.push("  （无模型信息）");
        } else {
          for (const m of models) {
            const display = m.name && m.name !== m.id ? `  ${m.name}` : "";
            lines.push(`  /model.${p.id}.${m.id}${display}`);
          }
        }
      } catch (err) {
        lines.push(`  （列出模型失败：${err instanceof Error ? err.message : String(err)}）`);
      }
    }
    lines.push("\n用 @N /model.provider.模型ID 精确切换。发 @N /help 查看更多。");
    return lines.join("\n");
  } catch (err) {
    return `列出模型失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Parse a /model.<arg> target into a model id (and optional provider). */
export async function resolveModelTarget(this: WechatBridge, llm: NonNullable<ReturnType<typeof llmRuntime>>, raw: string): Promise<
  { provider: string; model: string } | "not-found" | { ambiguous: string[] }
> {
  const providers = llm.listProviders();
  const providerIds = new Set(providers.map((p) => p.id));

  // If the first dot-segment is a known provider id, treat as provider.model.
  const dot = raw.indexOf(".");
  if (dot > 0) {
    const maybeProvider = raw.slice(0, dot);
    if (providerIds.has(maybeProvider)) {
      const model = raw.slice(dot + 1);
      if (model) return { provider: maybeProvider, model };
    }
  }

  // Otherwise treat the whole thing as a model id and search all providers.
  const matches: string[] = [];
  for (const p of providers) {
    try {
      const models = await llm.listModels(p.id);
      if (models.some((m) => m.id === raw)) matches.push(`/model.${p.id}.${raw}`);
    } catch {
      // skip providers that error
    }
  }
  if (matches.length === 0) return "not-found";
  if (matches.length === 1) {
    const [full] = matches;
    const parts = full.replace("/model.", "").split(".");
    const provider = parts[0];
    const model = parts.slice(1).join(".");
    return { provider, model };
  }
  return { ambiguous: matches };
}

/** Switch an agent's model. Uses the same api-proxy route the Web UI uses. */
export async function switchModel(this: WechatBridge, agent: Agent, target: string): Promise<string> {
  const llm = llmRuntime.call(this);
  if (!llm) return "LLM 服务不可用，无法切换模型。";

  const resolved = await resolveModelTarget.call(this, llm, target);

  if (resolved === "not-found") {
    // Fallback: try the agent's current provider.
    const currentProvider = agent.options.provider;
    if (currentProvider) {
      try {
        const models = await llm.listModels(currentProvider);
        if (models.some((m) => m.id === target)) {
          return await selectModelViaApi.call(this, agent, { provider: currentProvider, model: target });
        }
      } catch {
        // ignore
      }
    }
    return `未找到模型 ${target}。\n发 /model 查看可用模型列表。`;
  }

  if ("ambiguous" in resolved) {
    return `⚠️ 模型 ${target} 在多个 provider 存在，请指定 provider：\n${resolved.ambiguous.join("\n")}`;
  }

  return await selectModelViaApi.call(this, agent, resolved);
}

/**
 * Switch the model through ctx.apiProxy.sessions.selectModel — the same RPC
 * the Web UI model picker uses. This updates the UI's picked selection AND
 * persists the default, so the harness UI stays in sync.
 */
export async function selectModelViaApi(this: WechatBridge,
  agent: Agent,
  sel: { provider: string; model: string },
  reasoningEffort?: string,
): Promise<string> {
  const apiProxy = (this.ctx as unknown as {
    apiProxy?: {
      sessions?: {
        selectModel?: (request: { rpcId?: string; payload: { sessionId: string; provider: string; model: string; reasoningEffort?: string } }) => Promise<unknown>;
      };
    };
  }).apiProxy;
  if (!apiProxy?.sessions?.selectModel) {
    return "apiProxy 服务不可用，无法切换模型。";
  }
  try {
    // The service-side handler reads request.payload (and uses request.rpcId
    // to build the ok/err envelope), so wrap the payload accordingly.
    await apiProxy.sessions.selectModel({
      rpcId: `gateway-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      payload: {
        sessionId: agent.id,
        provider: sel.provider,
        model: sel.model,
        ...(reasoningEffort === void 0 ? {} : { reasoningEffort }),
      },
    });
  } catch (err) {
    return `切换失败：${err instanceof Error ? err.message : String(err)}`;
  }
  const effortNote = reasoningEffort === void 0 ? "" : `（effort: ${reasoningEffort}）`;
  this.log(`model switched -> ${sel.provider}/${sel.model}${effortNote}`);
  return `✅ 已设置：${sel.provider}/${sel.model}${effortNote}。下一条消息生效，UI 已同步。`;
}

/** Get the current provider/model/effort from the session's logged request header. */
export function currentSelection(this: WechatBridge, agent: Agent): { provider?: string; model?: string; reasoningEffort?: string } {
  try {
    const cfg = (agent.session.requestHeader?.()?.config ?? {}) as {
      provider?: string;
      model?: string;
      reasoningEffort?: string;
    };
    return { provider: cfg.provider, model: cfg.model, reasoningEffort: cfg.reasoningEffort };
  } catch {
    return { provider: agent.options.provider, model: agent.options.model };
  }
}

/**
 * Read the LIVE current model selection via the api-proxy `models` RPC.
 * This is the authoritative selection (what the harness UI shows), so it is
 * correct even right after a chained /model.xxx switch — unlike the session
 * request header, which lags until the next request.
 */
export async function currentSelectionLive(this: WechatBridge, agent: Agent): Promise<{ provider?: string; model?: string; reasoningEffort?: string }> {
  const apiProxy = (this.ctx as unknown as {
    apiProxy?: {
      sessions?: {
        models?: (request: { rpcId?: string; payload: { sessionId: string } }) => Promise<{
          rpcId?: string;
          result?: {
            ok?: boolean;
            value?: {
              current?: { provider?: string; model?: string; reasoningEffort?: string };
            };
          };
        }>;
      };
    };
  }).apiProxy;
  if (apiProxy?.sessions?.models) {
    try {
      const resp = await apiProxy.sessions.models({
        rpcId: `gateway-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        payload: { sessionId: agent.id },
      });
      // The server-side handler returns the envelope { rpcId, result: { ok, value } },
      // so `current` lives at result.value.current.
      const cur = resp?.result?.value?.current ?? (resp as { current?: { provider?: string; model?: string; reasoningEffort?: string } } | undefined)?.current;
      if (cur && cur.model) return cur;
    } catch {
      // fall through to the log-based read
    }
  }
  return currentSelection.call(this, agent);
}

/** View or set the reasoning effort via the same selectModel RPC (UI-synced). */
export async function setEffort(this: WechatBridge, agent: Agent, level: string): Promise<string> {
  const cur = await currentSelectionLive.call(this, agent);
  if (!cur.model) {
    return "当前会话没有可用模型，无法设置 effort。";
  }
  const provider = cur.provider ?? "";
  const model = cur.model;

  // No argument: show the current effort.
  if (!level) {
    return `当前 effort：${cur.reasoningEffort ?? "（默认）"}\n设置：@N /effort max|high|low|off|default`;
  }

  const VALID = new Set(["max", "high", "low", "off", "default"]);
  if (!VALID.has(level)) {
    return `无效 effort：${level}\n可用：max / high / low / off / default`;
  }

  // "default" clears the effort; otherwise pass it through.
  const effort = level === "default" ? undefined : level;
  return await selectModelViaApi.call(this, agent, { provider, model }, effort);
}
