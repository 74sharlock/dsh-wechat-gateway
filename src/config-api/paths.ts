/**
 * 「删除 bot」所需的路径计算。
 *
 * 只有一处：bot 的数据目录（人格、记忆、收图）。对话记录不在这里——那是 DSH 自己的
 * 会话存储，用户想收起它用界面的「归档」即可，插件不该教人去删宿主文件。
 */
import { existsSync } from "node:fs";

import { botDataRoot } from "./bot-dir.js";

/** bot 数据目录：固定 `<DSH_HOME>/dsh-wechat-gateway-bots/wechat/`，不再由用户配置。 */
export function botDataDir(): string {
  return botDataRoot();
}

/** 目录是否存在（界面决定要不要标「暂未找到」）。 */
export function dirExists(path: string): boolean {
  return path.length > 0 && existsSync(path);
}
