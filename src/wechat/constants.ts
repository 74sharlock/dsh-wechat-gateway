/** 发送限速、排队重试、聊天合并窗口等可调参数。 */












/** 相邻两条主动消息的最小间隔（毫秒）。 */
export const MIN_SEND_INTERVAL_MS = 600;

/** 撞限流后的重试退避基数（毫秒），按次数翻倍。 */
export const SEND_BACKOFF_MS = 2500;

/** 撞限流最多重试几次。 */
export const SEND_MAX_RETRY = 3;

/**
 * 连发合并窗口（毫秒）。
 *
 * 用户可能一秒内连发几条：若每条都立刻打断，会互相打断成「一直在重启」。
 * 所以先攒一小会儿，把窗口内的多条并成一条再打断一次。
 */
export const CHAT_MERGE_WINDOW_MS = 1200;

/**
 * 只发图、没配字时的等待窗口（毫秒）。
 *
 * 微信没法图文一起发，用户常常先甩一张图、隔几秒才补一句「这是啥」。
 * 等太短会把图单独送进去、模型只能瞎猜；等太久又显得迟钝。
 */
export const IMAGE_WAIT_WINDOW_MS = 5000;
