/**
 * iLink 扫码绑定：取二维码、查状态、写凭据。
 *
 * 自己实现的原因：依赖里的 auth/login-qr.js 会 import 一个未导出的内部包，
 * 在插件进程里直接 import 会抛 ERR_PACKAGE_PATH_NOT_EXPORTED。这里只取它实际
 * 发的两个请求，不做它那套终端交互、配对码重试、IDC 重定向。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const ILINK_BASE = "https://ilinkai.weixin.qq.com";

export async function requestLoginQrcode(): Promise<{ qrcode: string; link: string }> {
  const res = await fetch(`${ILINK_BASE}/ilink/bot/get_bot_qrcode?bot_type=3`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ local_token_list: [] }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json()) as {
    ret?: number;
    errmsg?: string;
    qrcode?: string;
    qrcode_img_content?: string;
  };
  if (data.ret !== undefined && data.ret !== 0) {
    throw new Error(`取二维码失败 ret=${data.ret} errmsg=${data.errmsg ?? ""}`);
  }
  if (!data.qrcode || !data.qrcode_img_content) throw new Error("取二维码返回缺字段");
  return { qrcode: data.qrcode, link: data.qrcode_img_content };
}

export interface LoginStatus {
  status: "wait" | "scaned" | "confirmed" | "expired";
  message?: string;
  credentials?: { botToken: string; botId: string; userId: string; baseUrl: string };
}

/**
 * 查一次扫码状态。接口本身是长轮询（服务端挂 30 秒左右），
 * 客户端超时当作「还没扫」，不算错误。
 */
export async function pollLoginStatus(qrcode: string): Promise<LoginStatus> {
  let data: {
    status?: string;
    bot_token?: string;
    ilink_bot_id?: string;
    ilink_user_id?: string;
    baseurl?: string;
  };
  try {
    const res = await fetch(
      `${ILINK_BASE}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
      { signal: AbortSignal.timeout(35_000) }
    );
    data = (await res.json()) as typeof data;
  } catch {
    return { status: "wait" };
  }

  switch (data.status) {
    case "confirmed": {
      const botToken = (data.bot_token ?? "").trim();
      const botId = (data.ilink_bot_id ?? "").trim();
      if (!botToken || !botId) return { status: "wait", message: "服务端说已确认但凭据不全，稍后再试" };
      return {
        status: "confirmed",
        credentials: {
          botToken,
          botId,
          userId: (data.ilink_user_id ?? "").trim(),
          baseUrl: (data.baseurl ?? ILINK_BASE).trim(),
        },
      };
    }
    case "expired":
      return { status: "expired", message: "二维码已过期，请重新生成" };
    case "scaned":
    case "scaned_but_redirect":
      return { status: "scaned", message: "已扫码，等待手机确认" };
    case "need_verifycode":
    case "verify_code_blocked":
      return { status: "scaned", message: "请在手机上输入数字完成验证" };
    case "binded_redirect":
      return { status: "confirmed", message: "这个微信之前已经绑定过" };
    default:
      return { status: "wait" };
  }
}

/** 把扫码拿到的凭据写进 wechat.json，其它已有键原样保留。 */
export function writeWechatCredentials(
  filePath: string,
  credentials: { botToken: string; botId: string; userId: string; baseUrl: string }
): void {
  let existing: Record<string, unknown> = {};
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf-8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      // 原文件坏了也照样覆盖：扫码结果是权威凭据
    }
  }
  writeFileSync(
    filePath,
    JSON.stringify({ ...existing, ...credentials, savedAt: new Date().toISOString() }, null, 2),
    "utf-8"
  );
}
