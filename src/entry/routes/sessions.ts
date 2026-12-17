/** 通讯录端点：可选会话列表、连接与 bot 状态。 */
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









import { readSessionTitle } from "../../session-info.js";
import { CONFIG_API_BASE, jsonResponse, listDir, scanAllSessions } from "../../config-api.js";



import { describeError } from "../../entry/helpers.js";


import type { RouteCtx, RouteHandler } from "./ctx.js";
import { rootsOf } from "../../session-info.js";

export function makeSessionsRoutes(
  rc: RouteCtx,
): Array<[string, RouteHandler]> {
  const { deps, currentConfig, botDir, currentBot, wrap } = rc;

  const sessionsHandler = wrap(async (req, res) => {
    if (req.method !== "GET") {
      jsonResponse(res, 405, { error: "method not allowed（GET）" });
      return;
    }
    const contacts = currentConfig().contacts ?? {};
    const selected = new Set(Object.values(contacts).map((v) => String(v)));
    // 通讯录显示名（bot 派活时用的名字）→ 可能一个会话挂了多个名字
    const aliases = new Map<string, string[]>();
    for (const [name, value] of Object.entries(contacts)) {
      const id = String(value);
      const list = aliases.get(id);
      if (list === undefined) aliases.set(id, [name]);
      else if (!list.includes(name)) list.push(name);
    }
    const aliasesOf = (id: string): string[] => aliases.get(id) ?? [];

    // 磁盘扫描：这样离线会话也能列出来（只用 agents.roots 只能看到活着的）
    const scanned = scanAllSessions(500);
    const liveIds = new Set<string>();
    try {
      for (const agent of rootsOf(deps.ctx)) liveIds.add(String(agent.id));
    } catch (err) {
      deps.ctx.logger.warn(`gateway: 读 live 会话失败：${describeError(err)}`);
    }

    // 排除 bot 自己：给自己派活没有意义）
    const selfBot = currentBot();
    const selfId = selfBot?.sessionId ? String(selfBot.sessionId) : "";

    const rows = scanned
      .filter((row) => row.id !== selfId)
      .map((row) => ({
        id: row.id,
        title: row.title || "(未命名)",
        workspace: row.workspace,
        live: liveIds.has(row.id),
        selected: selected.has(row.id),
        aliases: aliasesOf(row.id),
      }));

    // 补上「活着但磁盘还没落盘」的新会话（刚建的会话可能还没写文件）
    for (const id of liveIds) {
      if (id === selfId) continue; // 自己不进通讯录
      if (rows.some((row) => row.id === id)) continue;
      let title = "(新会话)";
      try {
        const agent = deps.ctx.agents.get(id as never);
        if (agent) title = readSessionTitle(deps.ctx, agent) ?? title;
      } catch {
        /* 拿不到就用占位标题 */
      }
      rows.unshift({
        id,
        title,
        workspace: "",
        live: true,
        selected: selected.has(id),
        aliases: aliasesOf(id),
      });
    }

    jsonResponse(res, 200, { sessions: rows });
  });

  // ── status：连接状态 + bot 对话状态 + 目录内容 ───────────
  const statusHandler = wrap(async (req, res) => {
    if (req.method !== "GET") {
      jsonResponse(res, 405, { error: "method not allowed（GET）" });
      return;
    }
    const dir = botDir();
    const bot = currentBot();
    let botAlive = false;
    if (bot?.sessionId) {
      try {
        botAlive = Boolean(deps.ctx.agents.get(bot.sessionId as never));
      } catch {
        botAlive = false;
      }
    }
    jsonResponse(res, 200, {
      wechat: {
        configured: Boolean(deps.getConfig()),
        running: Boolean(deps.getBridge()),
      },
      bot: bot
        ? { name: bot.name, sessionId: bot.sessionId, alive: botAlive }
        : { enabled: false },
      dir: { path: dir, items: listDir(dir) },
    });
  });

  // ── persona：读/写人格文件 ──────────────────────────────

  return [
    [`${CONFIG_API_BASE}/sessions`, sessionsHandler],
    [`${CONFIG_API_BASE}/status`, statusHandler],
  ];
}
