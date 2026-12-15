/** CDN 上传：POST octet-stream 拿 x-encrypted-param；4xx 不重试，5xx 重试 3 次。 */
import { CDN_MAX_ATTEMPTS } from "./types.js";

export interface CdnPutResult {
  ok: boolean;
  downloadParam?: string;
  status: number;
  error: string;
}

export async function putCiphertextToCdn(params: {
  cdnUrl: string;
  ciphertext: Buffer;
  timeoutMs: number;
}): Promise<CdnPutResult> {
  const { cdnUrl, ciphertext, timeoutMs } = params;
  let downloadParam: string | undefined;
let lastCdnError = "";
let cdnStatus = 0;
for (let attempt = 1; attempt <= CDN_MAX_ATTEMPTS; attempt++) {
  try {
    const res = await fetch(cdnUrl, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(ciphertext),
      signal: AbortSignal.timeout(timeoutMs),
    });
    cdnStatus = res.status;
    if (res.status >= 400 && res.status < 500) {
      const msg = res.headers.get("x-error-message") ?? (await res.text()).slice(0, 300);
      lastCdnError = `client error ${res.status}: ${msg}`;
      break; // 4xx 不重试
    }
    if (res.status !== 200) {
      lastCdnError = `server error ${res.status}: ${res.headers.get("x-error-message") ?? ""}`;
    } else {
      downloadParam = res.headers.get("x-encrypted-param") ?? undefined;
      if (downloadParam) break;
      lastCdnError = "200 但缺 x-encrypted-param 响应头";
    }
  } catch (err) {
    lastCdnError = err instanceof Error ? err.message : String(err);
  }
  if (attempt < CDN_MAX_ATTEMPTS) {
    await new Promise((r) => setTimeout(r, 200 * attempt));
  }
}
  return { ok: Boolean(downloadParam), downloadParam, status: cdnStatus, error: lastCdnError };
}
