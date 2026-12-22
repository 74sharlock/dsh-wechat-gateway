/**
 * 微信通道网关：把微信接入 DSH。
 *
 * 收：长轮询 iLink getupdates，把消息投给绑定的 DSH 会话或聊天 bot；
 * 发：注册 wechat_send 工具，让会话能把结果发回微信；
 * 配：Web UI 配置卡片 + 扫码绑定，凭据落在 wechat.json。
 */

import type { Context } from "@deepseek-ai/cordis";
import { loadWechatConfig } from "./config.js";
import { WechatBridge } from "./wechat.js";
import { setRuntimeDefaults } from "./chatbot.js";
import { markScheduleTurn } from "./chatbot/agent.js";
import { CONFIG_DEFAULTS, plainConfig, type GatewayConfig } from "./entry/schema.js";
import { describeError } from "./entry/helpers.js";
import { createGatewayState } from "./entry/state.js";
import { watchCredentials } from "./entry/credentials-watch.js";
import type { WechatConfig } from "./types.js";
import { registerToolsForAgent as registerToolsForAgentImpl, type ApplyToolsDeps } from "./entry/tools.js";
import { setChatToolBridgeProvider } from "./tool-registry.js";
import { rootsOf } from "./session-info.js";

import { registerWebRoutes, type WebRoutesDeps } from "./entry/web-routes.js";

export { Config } from "./entry/schema.js";
export type { GatewayConfig } from "./entry/schema.js";




export const name = "gateway";
// sessionTitle 必须在此声明：cordis 4 下未 inject 的服务属性拿不到值，
// 少了它 readSessionTitle 会静默返回 null → @ls 全部显示「未命名」
// （升级到 0.2.1 时这里被裁掉了，修复）。
export const inject = ["agents", "sessions", "tools", "commands", "llm", "sessionTitle"];


export function apply(ctx: Context, userConfig: Record<string, unknown> = {}): void {
  /**
   * ⚠️ 绝对不能再调 Config(userConfig)！
   *
   * cordis 在调用 apply 之前**已经**用本插件的 Config schema 校验过配置，
   * 传进来的字段值已经是 volatile 引用对象（{ get, [Symbol(volatile.write)] }）。
   * 再校验一次 → "ValidationError: $.wechatConfigPath expected string but got [object Object]"
   * → 插件不激活（事故：微信通道全断、插件页显示「异常」）。
   *
   * 正确做法：默认值 + 已校验值，各自 plainConfig 解包后合并。
   */
  const gatewayConfig: GatewayConfig = {
    ...CONFIG_DEFAULTS,
    ...(plainConfig(userConfig) as Partial<GatewayConfig>),
  };

  // 把插件配置注入 chatbot 运行时默认值（：不再硬编码路径/模型/通讯录）。
  /** 把一段配置写进 chatbot 的运行时默认值。 */
  const applyRuntimeDefaults = (cfg: GatewayConfig): void => {
    setRuntimeDefaults({
      chatEnabled: cfg.chatEnabled,
      provider: cfg.chatProvider,
      model: cfg.chatModel,
      reasoningEffort: cfg.chatReasoningEffort,
      botName: cfg.botName,
      userLabel: cfg.userLabel,
      contacts: cfg.contacts,
      // 能力开关：实现侧据此决定注册哪些工具（语音/图片恒开，不设开关）
      allowDispatch: cfg.botAllowDispatch,
      botTools: cfg.botTools,
      // 记忆相关开关：决定是否注入 MEMORY.md、每轮注入多少
      memory: cfg.botMemory,
    memoryMode: cfg.botMemoryMode,
      segments: cfg.botSegments,
    });
  };

  /**
   * 从 settings 服务读**最新**配置。
   *
   * 为什么需要：schema 字段标了 volatile，DSH 就认为「改了不用重载插件」（这是 UI 能显示的前提），
   * 那样 apply 不会再跑，缓存的 gatewayConfig 就过期了。所以每次变更都要重新 describe 取一次。
   * 拿不到 settings 服务（老版本 / 精简 profile）时直接回落到 apply 收到的配置。
   */
  const readLiveConfig = (fallback: GatewayConfig): GatewayConfig => {
    try {
      const settings = (
        ctx as unknown as { get?: (name: string) => unknown }
      ).get?.("settings") as
        | { describe?: (o?: { redactSecrets?: boolean }) => Array<{ ns?: string; value?: unknown }> }
        | undefined;
      const rows = settings?.describe?.({ redactSecrets: false }) ?? [];
      const row = rows.find((r) => r?.ns === "gateway");
      if (row && row.value && typeof row.value === "object") {
        return {
          ...fallback,
          ...(plainConfig(row.value) as Partial<GatewayConfig>),
        } as GatewayConfig;
      }
    } catch (err) {
      ctx.logger.warn(`gateway: 读取实时配置失败（沿用启动时的配置）：${describeError(err)}`);
    }
    return fallback;
  };

  applyRuntimeDefaults(gatewayConfig);

  // ── 微信通道状态（缓存 + 事件驱动刷新）────────────────────────────
  // 启动读一次；凭据文件改动由 watch 触发刷新；插件里保存配置也会刷新。
  // 凭据路径固定（DSH profile 下的 wechat.json），不走配置
  const readWechatConfig = (): WechatConfig | undefined => loadWechatConfig();
  const gatewayState = createGatewayState({
    ctx,
    readConfig: readWechatConfig,
  });

  // settings 页面里的改动不用重载插件 → 这里接住事件，立刻刷新运行时配置。
  try {
    ctx.on(
      "settings/document-updated" as never,
      ((ns: string) => {
        if (ns !== "gateway") return;
        applyRuntimeDefaults(readLiveConfig(gatewayConfig));
        // 凭据路径也可能被改，一并刷新通道
        gatewayState.refresh();
        ctx.logger.info("gateway: 配置已更新（settings）");
      }) as never,
      { global: true } as never
    );
  } catch {
    /* 老版本没有这个事件：只是改完要重载插件才生效，不影响功能 */
  }

  // 依赖用取值函数注入：bridge / config 随时可能变化
  const toolDisposers = new Map<string, () => void>();
  const toolsDeps: ApplyToolsDeps = {
    ctx,
    toolDisposers,
    getBridge: () => gatewayState.bridge as WechatBridge,
    getConfig: () => gatewayState.wechatConfig as WechatConfig,
  };
  const registerToolsForAgent = (agent: any): void =>
    registerToolsForAgentImpl(toolsDeps, agent);

  // 人格工具要能自己补注册（插件热重载后工具会被摘掉），所以把发送能力登记给
  // chatbot 侧取用：chatbot 不能反向依赖 wechat 通道，靠这张叶子登记表解耦。
  setChatToolBridgeProvider(() => {
    const bridge = gatewayState.bridge as WechatBridge | undefined;
    if (!bridge) return undefined;
    return {
      sendText: async (text: string) => bridge.sendTextToOwner(text),
      sendImage: async (path: string) => bridge.sendImageToOwner(path),
    };
  });
  const webRoutesDeps: WebRoutesDeps = {
    ctx,
    gatewayConfig,
    readLiveConfig,
    applyRuntimeDefaults,
    getBridge: () => gatewayState.bridge as WechatBridge,
    setBridge: () => {
      gatewayState.refresh();
    },
    getConfig: () => gatewayState.wechatConfig as WechatConfig,
    setConfig: () => {
      gatewayState.refresh();
    },
  };


  // 启动微信通道（未配置时打印提示，不会抛错）
  // 必须先于工具注册：插件热重载后旧工具已被摘掉，注册时要有 bridge 才会给现有 agent 补回人格工具
  gatewayState.refresh();

  // Register for existing root agents
  for (const agent of rootsOf(ctx)) {
    registerToolsForAgent(agent);
  }

  // Register for future root agents
  ctx.on("agent/created", ({ agent }) => {
    if (!rootsOf(ctx).includes(agent)) return undefined;
    registerToolsForAgent(agent);
    return undefined;
  });

  // 定时提醒投递到会话的回合（source.kind === "schedule"，正文以 [SCHEDULE REMINDER 开头）
  // 也要允许 chat_send / send_image。记下每个 agent 最近一次从 inbox 领取到的消息是不是提醒；
  // 不是（用户发的、变更通知等）就收回许可。
  ctx.on("agent/inbox/claimed", ((payload: {
    agent?: object;
    message?: { source?: { kind?: string }; content?: Array<{ text?: unknown }> };
  }) => {
    if (!payload?.agent) return;
    const message = payload.message;
    const text = Array.isArray(message?.content)
      ? message.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n")
      : "";
    const isReminder = message?.source?.kind === "schedule" && text.startsWith("[SCHEDULE REMINDER");
    markScheduleTurn(payload.agent, isReminder);
  }) as never);

  // 凭据文件被改动（手改、重新扫码写入）→ 刷新缓存与通道
  const credentialPath = readWechatConfig()?.configPath;
  const stopWatch = credentialPath ? watchCredentials(credentialPath, { onChanged: () => gatewayState.refresh() }) : () => {};

  // Cleanup on dispose

  // ── Web UI 配置接口（多端点；逻辑见 config-api.ts）──────────────────
  // 全部只允许本机访问。任何异常都以 JSON 返回，绝不让 DSH 的 listener 转成「400 空响应」。
  try {
    ctx.inject(["webServer"], (httpCtx: unknown) => {
      registerWebRoutes(webRoutesDeps, httpCtx);
    });
  } catch (err) {
    ctx.logger.warn(`gateway: 配置接口注册失败（不影响微信通道）：${describeError(err)}`);
  }

  ctx.effect(() => {
    return () => {
      stopWatch();
      gatewayState.stop();
      for (const dispose of toolDisposers.values()) {
        dispose();
      }
      toolDisposers.clear();
    };
  }, "gateway.cleanup()");
}