/** 插件入口用到的小工具：错误描述、二维码渲染、宿主机目录选择能力读取。 */






import { createRequire } from "node:module";




/** 统一的错误描述（Error → message，其它 → String）。 */
/** 把二维码链接渲染成 PNG data URI，浏览器直接显示。 */
export async function qrToDataUrl(content: string): Promise<string> {
  const nodeRequire = createRequire(import.meta.url);
  const mod = nodeRequire("qrcode") as { toDataURL: (input: string) => Promise<string> };
  return mod.toDataURL(content);
}

export function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 读目录选择能力对象。
 *
 * ctx.directoryPicker 是「能力缝」而不是能力本身：契约要求消费者走 capability
 * 取当前后端实现（native 弹系统对话框 / browse 提供列目录与建目录原语）。
 * 直接读 service.kind / service.list 永远是 undefined，端点会恒回 503。
 */
export function readDirectoryCapability(ctx: unknown): {
  kind?: string;
  list?: (path?: string, signal?: AbortSignal) => Promise<unknown>;
  createDirectory?: (path: string, name: string) => Promise<string>;
  pick?: (signal: AbortSignal) => Promise<string | null>;
} | undefined {
  const service = (ctx as { get?: (n: string) => unknown }).get?.("directoryPicker") as
    | { capability?: () => unknown; kind?: string }
    | undefined;
  if (!service) return undefined;
  if (typeof service.capability === "function") {
    try {
      return service.capability() as never;
    } catch {
      return undefined;
    }
  }
  // 兜底：某些版本可能直接把能力挂在服务对象上
  return service as never;
}
