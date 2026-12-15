/**
 * bot 端点：界面「保存配置」之后调用，确保 bot 存在并同步人格正文。
 *
 * 为什么单独一个端点：写配置（settings）与建 bot（会话 + 人格文件 + bot.json）是两件事，
 * 且有先后依赖——人格文件必须落在数据目录里，所以配置保存完再单独调这里。
 */
import { CONFIG_API_BASE, ensureBotLayout, jsonResponse, readJsonBody, writePersona } from "../../config-api.js";
import { activeBotEntry, createBot, loadChatbotConfig } from "../../chatbot.js";
import { describeError } from "../../entry/helpers.js";
import type { RouteCtx, RouteHandler } from "./ctx.js";

export function makeBotRoutes(rc: RouteCtx): Array<[string, RouteHandler]> {
  const { deps, botDir, wrap } = rc;

  const botHandler = wrap(async (req, res) => {
    if (req.method !== "POST") {
      jsonResponse(res, 405, { error: "method not allowed（POST）" });
      return;
    }
    const body = await readJsonBody(req);
    const persona = String(body?.persona ?? "");
    const dir = botDir();
    ensureBotLayout(dir);

    const existing = activeBotEntry(loadChatbotConfig());
    if (existing) {
      // 已有 bot：只同步人格正文，不换会话（换会话微信那头就接不上了）
      let personaFile = existing.personaFile;
      try {
        personaFile = writePersona(dir, existing.sessionId, persona);
      } catch (err) {
        deps.ctx.logger.warn(`gateway: 写人格文件失败：${describeError(err)}`);
      }
      jsonResponse(res, 200, {
        ok: true,
        created: false,
        bot: { name: existing.name, sessionId: existing.sessionId, personaFile },
      });
      return;
    }

    const made = await createBot(deps.ctx, { persona });
    if (!made.ok || !made.bot) {
      jsonResponse(res, 400, { ok: false, error: made.error ?? "创建 bot 失败" });
      return;
    }
    jsonResponse(res, 200, {
      ok: true,
      created: true,
      bot: made.bot,
      workspaceTitle: made.workspaceTitle,
      attachError: made.attachError,
    });
  });

  return [[`${CONFIG_API_BASE}/bot`, botHandler]];
}
