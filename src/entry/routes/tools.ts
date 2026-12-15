/** bot 工具清单端点：把宿主当前可用工具整理成「DSH 自带 / 第三方」两组给界面勾选。 */
import { CONFIG_API_BASE, jsonResponse } from "../../config-api.js";

import { ensureBotAgent } from "../../chatbot/agent.js";
import { collectToolCatalog, defaultSelection } from "../../chatbot/tool-catalog.js";

import type { RouteCtx, RouteHandler } from "./ctx.js";

const TOOLS_PATH = `${CONFIG_API_BASE}/tools`;

export function makeToolsRoutes(rc: RouteCtx): Array<[string, RouteHandler]> {
  const { deps, currentConfig, currentBot, wrap } = rc;

  const toolsHandler = wrap(async (req, res) => {
    if (req.method !== "GET") {
      jsonResponse(res, 405, { error: "method not allowed（GET）" });
      return;
    }
    const bot = currentBot();
    if (!bot) {
      // 还没建 bot：谈不上「bot 能用哪些工具」，界面据此隐藏勾选区
      jsonResponse(res, 200, { botExists: false, botActive: false, tools: [], selected: [], defaults: [] });
      return;
    }
    // bot 平时是 offline 的（会话在盘上、进程里没实例）；读清单前先叫醒它，
    // 否则工具链解析不出来，清单会缺一大半。微信投递走的是同一个入口。
    const agent = await ensureBotAgent(deps.ctx);
    if (!agent) {
      jsonResponse(res, 200, {
        botExists: true,
        botActive: false,
        tools: [],
        selected: [],
        defaults: [],
        error: "bot 的会话恢复不了，工具清单读不到",
      });
      return;
    }
    const catalog = collectToolCatalog(deps.ctx as unknown as { get?: (name: string) => unknown }, [agent]);
    const selected = currentConfig().botTools;
    const chosen = Array.isArray(selected) && selected.length > 0 ? selected : defaultSelection(catalog);
    jsonResponse(res, 200, {
      botExists: true,
      botActive: true,
      tools: catalog,
      selected: chosen,
      defaults: defaultSelection(catalog),
    });
  });

  return [[TOOLS_PATH, toolsHandler]];
}
