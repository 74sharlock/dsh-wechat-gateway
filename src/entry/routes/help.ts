/**
 * 「如何删除 bot」端点：告诉用户数据目录在哪，并能直接把它打开。
 *
 * 只讲一件事：bot 的人格、记忆、收图都在这一个目录里，删它即可。
 * 对话记录不在这里——那是 DSH 的会话存储，用户想收起就在界面里归档，
 * 插件不去碰宿主文件，也不教用户删文件。
 */
import { spawn } from "node:child_process";

import { botDataDir, dirExists } from "../../config-api/paths.js";
import { CONFIG_API_BASE, jsonResponse, personaFilePath, readJsonBody } from "../../config-api.js";
import { describeError } from "../../entry/helpers.js";
import type { RouteCtx, RouteHandler } from "./ctx.js";

/** 用系统默认方式打开目录（Windows 资源管理器 / macOS Finder / Linux 文件管理器）。 */
function openDirectory(path: string): void {
  const command =
    process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [path], { detached: true, stdio: "ignore" });
  child.unref();
}

export function makeHelpRoutes(rc: RouteCtx): Array<[string, RouteHandler]> {
  const { currentBot, wrap } = rc;

  const infoHandler = wrap(async (req, res) => {
    if (req.method !== "GET") {
      jsonResponse(res, 405, { error: "method not allowed（GET）" });
      return;
    }
    const bot = currentBot();
    const name = String(bot?.name ?? "").trim();
    const sessionId = String(bot?.sessionId ?? "");
    const dataDir = botDataDir();
    jsonResponse(res, 200, {
      botName: name,
      dataDir,
      dataDirExists: dirExists(dataDir),
      personaFile: sessionId ? personaFilePath(dataDir, sessionId) : "",
    });
  });

  // 打开目录：只接受数据目录这一个目标，不接受任意路径
  const openHandler = wrap(async (req, res) => {
    if (req.method !== "POST") {
      jsonResponse(res, 405, { error: "method not allowed（POST）" });
      return;
    }
    const body = await readJsonBody(req);
    if (String(body?.target ?? "") !== "data") {
      jsonResponse(res, 400, { error: "未知的目录目标（只支持 data）" });
      return;
    }
    const dataDir = botDataDir();
    if (!dataDir || !dirExists(dataDir)) {
      jsonResponse(res, 404, { error: "bot 数据目录还没有创建" });
      return;
    }
    try {
      openDirectory(dataDir);
      jsonResponse(res, 200, { ok: true, path: dataDir });
    } catch (err) {
      jsonResponse(res, 500, { error: `打开目录失败：${describeError(err)}` });
    }
  });

  return [
    [`${CONFIG_API_BASE}/delete-info`, infoHandler],
    [`${CONFIG_API_BASE}/open-directory`, openHandler],
  ];
}
