/** 扫码登录端点：申请二维码、查扫码状态；含凭据落盘与重绑。 */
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




import { join } from "node:path";
import { pollLoginStatus, requestLoginQrcode, writeWechatCredentials } from "../../login-qr.js";

import { CONFIG_API_BASE, dshHome, jsonResponse } from "../../config-api.js";



import { qrToDataUrl } from "../../entry/helpers.js";


import type { RouteCtx, RouteHandler } from "./ctx.js";

export function makeLoginRoutes(
  rc: RouteCtx,
): Array<[string, RouteHandler]> {
  const { deps, wrap } = rc;

  // 凭据路径不给用户配：固定写到 DSH profile 目录下的 wechat.json
  const wechatConfigPathForWrite = (): string => join(dshHome(), "profiles", "web", "wechat.json");

  /** 扫码成功后换绑：写凭据文件 → 通知运行时重新读配置（通道会自己停旧起新）。 */
  const rebindWechat = (
    credentials: { botToken: string; botId: string; userId: string; baseUrl: string }
  ): { ok: boolean; error?: string } => {
    const file = wechatConfigPathForWrite();
    writeWechatCredentials(file, credentials);
    // 文件已改，watch 也会触发；这里主动刷一次，保证扫码返回时通道已就绪
    deps.setBridge();
    return deps.getBridge() ? { ok: true } : { ok: false, error: "新凭据写入后读不出来" };
  };

  // ── login-qr：申请扫码二维码 ────────────────────────────
  const loginQrHandler = wrap(async (req, res) => {
    if (req.method !== "POST") {
      jsonResponse(res, 405, { error: "method not allowed（POST）" });
      return;
    }
    // 绑定微信不需要任何前置条件：扫码是配置的第一步
    const { qrcode, link } = await requestLoginQrcode();
    jsonResponse(res, 200, { qrcode, link, image: await qrToDataUrl(link) });
  });

  // ── login-status：查一次扫码状态 ─────────────────────────
  const loginStatusHandler = wrap(async (req, res) => {
    if (req.method !== "GET") {
      jsonResponse(res, 405, { error: "method not allowed（GET）" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://local");
    const qrcode = (url.searchParams.get("qrcode") ?? "").trim();
    if (!qrcode) {
      jsonResponse(res, 400, { error: "缺少 qrcode" });
      return;
    }
    const result = await pollLoginStatus(qrcode);
    if (result.status !== "confirmed" || !result.credentials) {
      jsonResponse(res, 200, result);
      return;
    }
    const rebound = rebindWechat(result.credentials);
    jsonResponse(res, 200, {
      status: "confirmed",
      botId: result.credentials.botId,
      rebindOk: rebound.ok,
      rebindError: rebound.error,
    });
  });


  return [
    [`${CONFIG_API_BASE}/login-qr`, loginQrHandler],
    [`${CONFIG_API_BASE}/login-status`, loginStatusHandler],
  ];
}
