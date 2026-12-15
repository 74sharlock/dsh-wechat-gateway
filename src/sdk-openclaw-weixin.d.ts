/**
 * 上游 SDK 未随包提供 .d.ts，只提供纯 ESM 的 js 产物。这里仅声明网关复用到的
 * 三个纯函数原件，保持最小面：
 *   cdn/aes-ecb.js   AES-128-ECB 加解密 + 密文长度
 *   cdn/cdn-url.js   仅 upload_param 时拼 CDN 上传地址
 *   media/mime.js    扩展名 ↔ MIME
 * 其余模块会牵连可选宿主包，故不使用 —— 对应链路由 src/weixin-media.ts 自行实现。
 */
declare module "@tencent-weixin/openclaw-weixin/dist/src/cdn/aes-ecb.js" {
  /** 用 AES-128-ECB（PKCS7 填充）加密。 */
  export function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer;
  /** 用 AES-128-ECB（PKCS7 填充）解密。 */
  export function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer;
  /** 计算 AES-128-ECB 密文长度（PKCS7 按 16 字节对齐）。 */
  export function aesEcbPaddedSize(plaintextSize: number): number;
}

declare module "@tencent-weixin/openclaw-weixin/dist/src/cdn/cdn-url.js" {
  /** 由 upload_param + filekey 拼 CDN 上传地址。 */
  export function buildCdnUploadUrl(params: {
    cdnBaseUrl: string;
    uploadParam: string;
    filekey: string;
  }): string;
  /** 由 encrypt_query_param 拼 CDN 下载地址。 */
  export function buildCdnDownloadUrl(encryptedQueryParam: string, cdnBaseUrl: string): string;
}

declare module "@tencent-weixin/openclaw-weixin/dist/src/media/mime.js" {
  /** 扩展名 → MIME；未知返回 application/octet-stream。 */
  export function getMimeFromFilename(filename: string): string;
  /** MIME → 扩展名；未知返回 .bin。 */
  export function getExtensionFromMime(mimeType: string): string;
  /** Content-Type 或 URL → 扩展名；未知返回 .bin。 */
  export function getExtensionFromContentTypeOrUrl(contentType: string | null, url: string): string;
}
