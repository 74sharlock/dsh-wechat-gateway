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

import type { Context } from "@deepseek-ai/cordis";



import { WechatBridge } from "../wechat.js";
import { activeBotEntry, loadChatbotConfig } from "../chatbot.js";




import { defaultBotDir, isCrossSiteRequest, isLocalRequest, jsonResponse } from "../config-api.js";


import { type GatewayConfig } from "../entry/schema.js";
import { describeError } from "../entry/helpers.js";
import type { WechatConfig } from "../types.js";
export interface WebRoutesDeps {
  ctx: Context;
  gatewayConfig: GatewayConfig;
  readLiveConfig: (fallback: GatewayConfig) => GatewayConfig;
  applyRuntimeDefaults: (cfg: GatewayConfig) => void;
  getBridge: () => WechatBridge;
  /** 通知运行时「凭据变了」：它自己重新读文件并重建通道，路由不构造 bridge。 */
  setBridge: () => void;
  getConfig: () => WechatConfig;
  /** 同上：凭据变更后刷新运行时缓存。 */
  setConfig: () => void;
}

/** 注册全部 Web 端点；httpCtx 是 ctx.inject(["webServer"]) 注入进来的那层。 */
import { makeConfigRoutes } from "./routes/config.js";
import { makeSessionsRoutes } from "./routes/sessions.js";
import { makePersonaRoutes } from "./routes/persona.js";
import { makeBotRoutes } from "./routes/bot.js";
import { makeHelpRoutes } from "./routes/help.js";
import { makeLoginRoutes } from "./routes/login.js";
import { makeToolsRoutes } from "./routes/tools.js";
import type { RouteCtx } from "./routes/ctx.js";

export function registerWebRoutes(deps: WebRoutesDeps, httpCtx: unknown): void {
  const server = (httpCtx as { webServer?: { register?: (r: unknown) => () => void } }).webServer;
  if (!server || typeof server.register !== "function") return;

  /** 读当前生效的配置（settings 优先，回落 apply 时的值）。 */
  const currentConfig = (): GatewayConfig => deps.readLiveConfig(deps.gatewayConfig);

  /** bot 数据目录：固定一处，不再由用户配置。 */
  const botDir = (): string => defaultBotDir();

  /** 当前 bot 条目。 */
  const currentBot = () => {
    try {
      const chatConfig = loadChatbotConfig();
      const bot = activeBotEntry(chatConfig);
      return bot && chatConfig.enabled ? bot : undefined;
    } catch {
      return undefined;
    }
  };

  /** 统一包一层：鉴权 + 异常兜底。 */
  const wrap =
    (fn: (req: any, res: any) => Promise<void>) =>
    async (req: any, res: any): Promise<void> => {
      try {
        if (!isLocalRequest(req)) {
          jsonResponse(res, 403, { error: "local access only" });
          return;
        }
        if (isCrossSiteRequest(req)) {
          jsonResponse(res, 403, { error: "cross-site request rejected" });
          return;
        }
        await fn(req, res);
      } catch (err) {
        const message = describeError(err);
        deps.ctx.logger.warn(`gateway: 配置接口异常：${message}`);
        try {
          jsonResponse(res, 500, { error: message });
        } catch {
          /* 响应都发不出去就放弃 */
        }
      }
    };

  // ── config ────────────────────────────────────────────

  const rc: RouteCtx = { deps, ctx: deps.ctx, currentConfig, botDir, currentBot, wrap };
  const routes: Array<[string, (req: any, res: any) => Promise<void>]> = [
    ...makeConfigRoutes(rc),
    ...makeSessionsRoutes(rc),
    ...makePersonaRoutes(rc),
    ...makeBotRoutes(rc),
    ...makeHelpRoutes(rc),
    ...makeLoginRoutes(rc),
    ...makeToolsRoutes(rc),
  ];
  for (const [routePath, handler] of routes) {
    try {
      // auth: "required" 让宿主路由准入先验一边（要求已认证的 Peer），0.2.3+ 生效；
      // 包里的 engines.dsh 也据此收窄，不让老版本装上来绕过。
      const dispose = server.register({ kind: "exact", path: routePath, handler, auth: "required" });
      deps.ctx.effect(() => dispose, `wechat-gateway.endpoint:${routePath}`);
    } catch (err) {
      deps.ctx.logger.warn(`gateway: 端点注册失败 ${routePath}：${describeError(err)}`);
    }
  }
  deps.ctx.logger.info(`gateway: 配置接口已注册（${routes.length} 个端点）`);
}
