/**
 * 给每个 root agent 注册工具：微信发送、聊天人格工具等。
 *
 * 依赖注入约定：对象引用不变的（ctx / toolDisposers）直接传值；
 * bridge 与 config 会在客户端重新绑定后变化，传取值函数读当前值而不是快照。
 * 取值函数按「调用方已判空」声明为非空：函数体内每处使用前都有 if 守卫，
 * 若声明成可空，每次调用都是新表达式、TS 无法跨调用收窄，会出现大量误报。
 */

export interface ApplyToolsDeps {
  ctx: Context;
  toolDisposers: Map<string, () => void>;
  getBridge: () => WechatBridge;
  getConfig: () => WechatConfig;
}

import type { WechatConfig } from "../types.js";
/**
 * 微信通道网关：把微信接入 DSH。
 *
 * 收：长轮询 iLink getupdates，把消息投给绑定的 DSH 会话或聊天 bot；
 * 发：注册 wechat_send 工具，让会话能把结果发回微信；
 * 配：Web UI 配置卡片 + 扫码绑定，凭据落在 wechat.json。
 */

import type { Context } from "@deepseek-ai/cordis";

import { defineTool } from "@deepseek-ai/dsh-tools";

import { WechatBridge } from "../wechat.js";
import { activeBotEntry, loadChatbotConfig, registerChatTools } from "../chatbot.js";
import { isWechatTurn } from "../chatbot/agent.js";





import { ATTACHMENTS_PARAM, normalizeAttachments, type RawAttachment } from "../attachments.js";
import { clearWechatSendDisposer, setWechatSendDisposer } from "../tool-registry.js";

import { describeError } from "../entry/helpers.js";

export function registerToolsForAgent(deps: ApplyToolsDeps, agent: any): void {
  if (deps.toolDisposers.has(agent.id)) return;

  const disposers: Array<() => void> = [];
  const agentId = String(agent.id);

  // 人格会话不挂 wechat_send：它已经有 chat_send（分段、闸门都对）。
  // 两个功能重叠的工具同时在场，模型会挑错，所以只留人格那一个。
  const botEntry = (() => {
    try {
      return activeBotEntry(loadChatbotConfig());
    } catch {
      return undefined;
    }
  })();
  const isChatBotSession = Boolean(botEntry && String(botEntry.sessionId) === agentId);

  // Register wechat_send tool if the WeChat channel is configured.
  if (isChatBotSession) {
    // 人格会话只留 chat_send：两个功能重叠的发送工具同时在场，模型会挑错
    console.log("[gateway] 人格会话不注册 wechat_send（只留 chat_send）");
  }
  if (deps.getBridge() && !isChatBotSession) {
    const wechatDispose = agent.ctx.tools.register(
      defineTool({
        name: "wechat_send",
        description:
          `发送微信消息通知用户。` +
          `完成任务后调用此工具将结果通过微信发送给用户。body 为纯文本正文。`,
        parameters: {
          body: {
            type: "string",
            required: true,
            description: "微信消息正文（纯文本）；有附件时作为图片/文件的说明文字",
          },
          attachments: ATTACHMENTS_PARAM,
        },
        output: {
          schema: {
            oneOf: [
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  sent: { type: "boolean", required: true, const: true },
                },
              },
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  sent: { type: "boolean", required: true, const: false },
                  error: { type: "string", required: true },
                },
              },
            ],
          },
          render: (_args: unknown, value: unknown) => [
            { type: "text", text: JSON.stringify(value) },
          ],
        },
        async execute(args: {
          body: string;
          attachments?: RawAttachment[];
        }): Promise<{ sent: true } | { sent: false; error: string }> {
          if (!deps.getConfig() || !deps.getBridge()) {
            return { sent: false, error: "wechat not configured" };
          }
          // 聊天人格会话不许用这条通用通道绕开渠道门禁：
          // 它在 Web UI 里被触发时，只有微信来的回合才允许往外发。
          const chatBot = activeBotEntry(loadChatbotConfig());
          const isChatBotSession = chatBot && String(chatBot.sessionId) === String(agent.id);
          if (isChatBotSession && !isWechatTurn(agent)) {
            return {
              sent: false,
              error: "本轮不是微信消息触发的，不往微信发（请在当前对话里直接回复）",
            };
          }
          const rawAttachments = Array.isArray(args.attachments)
            ? args.attachments.filter(Boolean)
            : [];

          // 纯文本路径保持原样（不许因为加附件把现在能用的文本发坏）。
          if (rawAttachments.length === 0) {
            const result = await deps.getBridge().sendQueuedText(deps.getConfig().userId, args.body);
            return result.ok ? { sent: true } : { sent: false, error: result.error ?? "unknown" };
          }

          // 有附件：走 SDK 的 sendWeixinMediaFile（按 MIME 自动路由）。
          const normalized = await normalizeAttachments(rawAttachments);
          if (!normalized.ok) return { sent: false, error: normalized.error };

          const caption =
            normalized.captions.length > 0
              ? `${args.body}\n\n附件说明：\n${normalized.captions.join("\n")}`
              : args.body;

          const errors: string[] = [];
          for (let i = 0; i < normalized.value.length; i++) {
            const att = normalized.value[i];
            // 文字随第一条附件一起发，避免刷屏
            const text = i === 0 ? caption : undefined;
            const result = att.path
              ? await deps.getBridge().sendMedia(deps.getConfig().userId, att.path, text)
              : await deps.getBridge().sendMediaBuffer(
                  deps.getConfig().userId,
                  att.filename,
                  att.content as Uint8Array,
                  text
                );
            if (!result.ok) errors.push(`${att.filename}: [${result.code ?? "E_UNKNOWN"}] ${result.error ?? "未知错误"}`);
          }
          return errors.length === 0
            ? { sent: true }
            : { sent: false, error: errors.join("; ") };
        },
        presentCall: () => ({
          card: "generic",
          title: "Send WeChat message",
          kind: "other",
        }),
      })
    );
    disposers.push(wechatDispose);
    // 记下句柄：这个 agent 之后可能变成「聊天人格」（先有会话、后建 bot），
    // 那时要把这条通用通道工具摘掉，只留 chat_send。
    setWechatSendDisposer(agentId, wechatDispose);
  }

  // 若这个 agent 正是「当前聊天人格」→ 给它注册极简聊天工具）
  if (deps.getBridge()) {
    try {
      const chatConfig = loadChatbotConfig();
      const bot = activeBotEntry(chatConfig);
      if (bot && bot.sessionId === String(agent.id) && chatConfig.enabled) {
        const disposeChat = registerChatTools(agent, {
          sendText: (text: string) => deps.getBridge()!.sendTextToOwner(text),
          sendImage: (path: string) => deps.getBridge()!.sendImageToOwner(path),
          hostCtx: deps.ctx,
        });
        disposers.push(disposeChat);
        deps.ctx.logger.info(`gateway: chat tools registered for 「${bot.name}」`);
        console.log("[gateway] 人格工具已就绪");
      }
    } catch (err) {
      deps.ctx.logger.warn(`gateway: chat tool registration failed: ${describeError(err)}`);
    }
  }
  const disposeAll = () => {
    for (const d of disposers) d();
  };
  deps.toolDisposers.set(agent.id, disposeAll);

  agent.ctx.on("agent/disposed", () => {
    clearWechatSendDisposer(agentId);
    const d = deps.toolDisposers.get(agent.id);
    if (d) {
      d();
      deps.toolDisposers.delete(agent.id);
    }
  });
}
