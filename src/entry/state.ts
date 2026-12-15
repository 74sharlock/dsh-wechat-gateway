/**
 * 微信通道的运行时状态：配置缓存 + 通道实例。
 *
 * 设计取舍：只做「事件驱动刷新」，不做兜底。
 *   - 启动读一次；
 *   - 配置文件的改动由 watch 触发刷新；
 *   - 插件里保存配置后主动刷新；
 *   - 其它异常（文件损坏、权限、磁盘）就让它报错，不猜、不自动修复。
 */
import type { Context } from "@deepseek-ai/cordis";

import type { WechatConfig } from "../types.js";
import { WechatBridge } from "../wechat.js";

export interface GatewayState {
  /** 当前微信通道；未配置凭据时为 null。 */
  bridge: WechatBridge | null;
  /** 当前凭据（跑着的那个通道用的）。 */
  wechatConfig?: WechatConfig;
  /** 重新读凭据；凭据变了就重建通道（先停旧的，避免两个轮询器抢消息）。 */
  refresh(): WechatBridge | null;
  /** 停掉通道并清空（插件卸载时用）。 */
  stop(): void;
}

/**
 * 创建通道状态。
 *
 * @param readConfig 每次刷新时现读凭据（调用方决定从哪读、要不要解析）。
 */
export function createGatewayState(opts: {
  ctx: Context;
  readConfig: () => WechatConfig | undefined;
  log?: (msg: string) => void;
}): GatewayState {
  const log = opts.log ?? ((msg: string) => console.log(`[gateway] ${msg}`));
  const state: GatewayState = {
    bridge: null,
    wechatConfig: undefined,
    refresh() {
      const cfg = opts.readConfig();
      const signature = cfg ? `${cfg.configPath}|${cfg.botToken}|${cfg.baseUrl}|${cfg.userId}` : "";
      const current = state.wechatConfig
        ? `${state.wechatConfig.configPath}|${state.wechatConfig.botToken}|${state.wechatConfig.baseUrl}|${state.wechatConfig.userId}`
        : "";

      if (cfg && state.bridge && signature === current) return state.bridge;
      if (!cfg) {
        if (state.bridge) {
          state.bridge.stop();
          state.bridge = null;
          log("WeChat channel stopped (no credentials)");
        }
        state.wechatConfig = undefined;
        return null;
      }
      if (state.bridge) {
        // 换绑：旧通道的待回复消息直接丢弃，不等待
        state.bridge.stop();
        state.bridge = null;
        log("WeChat channel restarting (credentials changed)");
      }
      state.wechatConfig = cfg;
      state.bridge = new WechatBridge(opts.ctx, cfg);
      state.bridge.start();
      log(`WeChat channel enabled (${cfg.configPath})`);
      return state.bridge;
    },
    stop() {
      state.bridge?.stop();
      state.bridge = null;
      state.wechatConfig = undefined;
    },
  };
  return state;
}
