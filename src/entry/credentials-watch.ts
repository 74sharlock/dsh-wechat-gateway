/**
 * 监听微信凭据文件，改动后触发回调。
 *
 * 盯目录而不是盯文件：编辑器保存是「写临时文件再 rename 覆盖」，
 * 只 watch 文件本身在 Windows 上会丢监听。
 *
 * 不做去抖之外的任何兜底：watch 失效就失效，用户重启一次即可，不值得为它加轮询。
 */
import { watch } from "node:fs";
import { basename, dirname } from "node:path";

export interface WatchOptions {
  onChanged: () => void;
  log?: (msg: string) => void;
}

/**
 * @returns 停止监听的函数（挂到 ctx.effect 上，插件卸载时自动清理）。
 */
export function watchCredentials(filePath: string, opts: WatchOptions): () => void {
  const log = opts.log ?? ((msg: string) => console.warn(`[gateway] ${msg}`));
  const target = basename(filePath);
  const dir = dirname(filePath);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const debounced = (): void => {
    if (timer) clearTimeout(timer);
    // 编辑器一次保存常常连发多个事件，聚合成一次刷新
    timer = setTimeout(() => {
      timer = null;
      try {
        opts.onChanged();
      } catch (err) {
        log(`credential refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }, 150);
  };

  let watcher: ReturnType<typeof watch> | null = null;
  try {
    watcher = watch(dir, (_event, filename) => {
      // 有些平台不传 filename，这时按「可能是目标文件」处理
      if (filename && String(filename) !== target) return;
      debounced();
    });
  } catch (err) {
    log(`watch ${dir} failed: ${err instanceof Error ? err.message : String(err)}`);
    return () => {};
  }
  watcher.on("error", (err) => log(`watch error: ${err.message}`));

  return () => {
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}
