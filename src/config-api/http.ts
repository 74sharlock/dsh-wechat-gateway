/** 配置端点的 HTTP 底座：本机校验、统一 JSON 响应、读请求体。 */
/**
 * config-api.ts —— 微信网关的 Web UI 配置接口（
 *
 * 为什么单独一个文件：index.ts 里已经堆了微信/bot 两套东西，配置接口
 * 还要读会话列表、模型目录、人格文件、状态，放一起会失控。
 *
 * 端点一览（全部只允许本机访问）：
 *   GET    /plugins/wechat-gateway/config   读当前配置
 *   PATCH  /plugins/wechat-gateway/config   写配置（含建目录/建对话/写人格的副作用）
 *   GET    /plugins/wechat-gateway/sessions 列出所有 DSH 对话（通讯录改成选择器）
 *   GET    /plugins/wechat-gateway/models   列出 provider/模型（模型选择器用）
 *   GET    /plugins/wechat-gateway/persona  读 bot 人格正文
 *   PUT    /plugins/wechat-gateway/persona  写 bot 人格正文
 *   GET    /plugins/wechat-gateway/status   连接状态 + bot 对话状态
 *   POST   /plugins/wechat-gateway/reset    重置 bot 对话（新建一个）
 */





/** 端点前缀（插件 id 是 gateway，但 URL 用可读名）。 */
export const CONFIG_API_BASE = "/plugins/wechat-gateway";

/** 配置端点的最小请求/响应形状（只用到这些成员）。 */
export interface ApiRequest {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
}

export interface ApiResponse {
  writeHead?: (status: number, headers: Record<string, string | number>) => unknown;
  setHeader?: (name: string, value: string) => unknown;
  end: (body?: string) => unknown;
}

/** 只允许本机访问：配置端点会返回本地路径，不能对局域网开放。 */
export function isLocalRequest(req: ApiRequest): boolean {
  const addr = req.socket?.remoteAddress ?? "";
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(addr)) return false;
  const host = req.headers?.host;
  if (typeof host === "string" && host.length > 0) {
    try {
      const parsed = new URL(`http://${host}`);
      if (parsed.username || parsed.password) return false;
      if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * 同源校验：拒绝跨站请求。
 *
 * isLocalRequest 只看对端地址和 Host —— 同一浏览器里别的网页往 127.0.0.1 发
 * 请求，这两项都对得上。浏览器会带 Sec-Fetch-Site / Origin，据此判断；
 * 桌面客户端（dsh-app://）的请求不带这两个头，放行。
 */
export function isCrossSiteRequest(req: ApiRequest): boolean {
  const headers = req.headers ?? {};
  if (headers["sec-fetch-site"] === "cross-site") return true;
  const origin = headers.origin;
  if (typeof origin === "string" && origin !== "") {
    try {
      return new URL(origin).host !== headers.host;
    } catch {
      return true;
    }
  }
  return false;
}

/** 统一 JSON 响应（必须用 writeHead —— DSH 的 res 外面套了 gzip 中间件）。 */
export function jsonResponse(res: ApiResponse, status: number, body: unknown): void {
  let payload: string;
  try {
    payload = JSON.stringify(body);
  } catch (err) {
    payload = JSON.stringify({ error: `响应序列化失败：${String(err)}` });
  }
  try {
    if (typeof res.writeHead === "function") {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-length": Buffer.byteLength(payload, "utf-8"),
      });
    }
  } catch {
    try {
      res.setHeader?.("content-type", "application/json; charset=utf-8");
    } catch {
      /* ignore */
    }
  }
  res.end(payload);
}

/** 读请求体并解析 JSON（失败抛错，由调用方转成 400）。 */
export async function readJsonBody(req: ApiRequest): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  const iterator = req[Symbol.asyncIterator];
  if (typeof iterator === "function") {
    for await (const chunk of req as AsyncIterable<unknown>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("请求体必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}
