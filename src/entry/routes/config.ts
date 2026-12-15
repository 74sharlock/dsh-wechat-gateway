/** 配置端点：读配置 + 保存后的三个副作用（建目录、补会话、同步改名）。 */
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










import { BOT_LAYOUT, CONFIG_API_BASE, defaultBotDir, ensureBotLayout, jsonResponse, readJsonBody } from "../../config-api.js";



import { describeError } from "../../entry/helpers.js";
import { CONFIG_FIELDS } from "../schema.js";


import type { RouteCtx, RouteHandler } from "./ctx.js";

export function makeConfigRoutes(
  rc: RouteCtx,
): Array<[string, RouteHandler]> {
  const { deps, currentConfig, botDir, wrap } = rc;

  /**
   * 只保留 schema 声明过的字段。
   *
   * 为什么读也要过滤：配置文件里可能留着历史版本删掉的字段，读出来原样塞给界面，
   * 界面下一轮保存又原样送回，等于天天在传输一堆死字段；而且一旦桥面收紧校验，
   * 保存就会莫名 500。读写两侧用同一份名单，脏键就不会再往外跑。
   */
  const knownFields = (value: unknown): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries((value ?? {}) as Record<string, unknown>)) {
      if (CONFIG_FIELDS.includes(key)) out[key] = item;
    }
    return out;
  };

  const configHandler = wrap(async (req, res) => {
    if (req.method === "GET") {
      const settings = (deps.ctx as unknown as { get?: (n: string) => unknown }).get?.("settings") as
        | { update?: Function }
        | undefined;
      jsonResponse(res, 200, {
        config: knownFields(currentConfig()),
        namespace: "gateway",
        canWrite: typeof settings?.update === "function",
        // botDir = 当前生效目录（可能来自用户配置）；botDirDefault = 纯默认值。
        // UI 的「留空则用 X」必须展示 botDirDefault，不能把用户自己的路径当默认值（会泄露路径）。
        botDir: botDir(),
        botDirDefault: defaultBotDir(),
        botLayout: BOT_LAYOUT,
      });
      return;
    }
    if (req.method !== "PATCH" && req.method !== "POST") {
      jsonResponse(res, 405, { error: "method not allowed（GET / PATCH）" });
      return;
    }
    const patch = await readJsonBody(req);
    // 只接受 schema 声明过的字段：老版本留在配置文件里的已删字段会被桥面拒绝，
    // 用户看到的是「保存失败 HTTP 500」却找不到原因，所以入口处先过滤掉。
    const incoming: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
      if (CONFIG_FIELDS.includes(key)) incoming[key] = value;
    }
    // 前置校验：开启聊天 Bot 必须有工作目录。
    // 目的不是"提示用户去设置"，而是让「已启用但没目录」这个状态不可能存在——
    // 运行时因此只需要区分「bot 就绪 / 未就绪」两种状态。
    //
    // 两处口径必须与界面一致，否则这条防线形同虚设：

    const settings = (deps.ctx as unknown as { get?: (n: string) => unknown }).get?.("settings") as
      | { update?: Function }
      | undefined;
    if (typeof settings?.update !== "function") {
      jsonResponse(res, 503, { error: "当前 DSH 版本 settings 只读，请改 cordis.patch.yml" });
      return;
    }
    await settings.update("gateway", incoming);
    deps.applyRuntimeDefaults(deps.readLiveConfig(deps.gatewayConfig));

    // ── 保存副作用：建 bot 目录模板 ────────────────────────────
    // 为什么放在保存里：用户改完工作目录点保存，就该看到目录被建好，
    // 而不是等到第一次聊天才报「目录不存在」。
    // 每一步单独保错：建目录失败不该让整个保存失败（配置本身已经写进去了）。
    const effects: Array<{ step: string; ok: boolean; detail?: string }> = [];
    const liveCfg = deps.readLiveConfig(deps.gatewayConfig);
    if (liveCfg.chatEnabled) {
      // ── 副作用 1：建目录模板 ─────────────────────────────
      try {
        const dir = botDir();
        ensureBotLayout(dir);
        effects.push({ step: "目录模板", ok: true, detail: dir });
      } catch (err) {
        effects.push({ step: "目录模板", ok: false, detail: describeError(err) });
      }

      // 副作用 2（建 bot 会话）不在这里做：它依赖「保存后的工作目录」，
      // 放在保存流程里会用到旧目录。改由 POST /bot 在保存完成后单独完成。
    }
    // wechatBound：没绑定时前端要醒目提示「消息渠道不通」——
    // 否则用户保存完以为好了，发 @help 没反应还以为是插件坏了。
    jsonResponse(res, 200, {
      ok: true,
      config: knownFields(currentConfig()),
      effects,
      wechatBound: Boolean(deps.getConfig()),
    });
  });

  // ── sessions：通讯录改成勾选 ────────────────────────────

  return [
    [`${CONFIG_API_BASE}/config`, configHandler],
  ];
}
