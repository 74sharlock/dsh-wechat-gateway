






import { SessionId } from "@deepseek-ai/dsh-session";


import { listLiveAgents, readSessionTitle } from "../session-info.js";

import { activeBotEntry, CHATBOT_NOT_READY_HINT, createBot, isChatBotReady, loadChatbotConfig, registerChatTools } from "../chatbot.js";
import type { WechatBridge } from "./bridge.js";
import { sendImageToOwner, sendQueuedText, sendTextChunked, sendTextToOwner } from "./outbound.js";
import { handleChatQueued } from "./chat-flow.js";
import { dispatchCustomCommand, helpText, runAgentCommand } from "./agent-commands.js";
import { openCollect, routeCollectCommand } from "./collect.js";
import { inject } from "./inject.js";
import { CHAT_MERGE_WINDOW_MS, IMAGE_WAIT_WINDOW_MS } from "./constants.js";
import { WeixinMessage, extractText, extractInboundImages, extractInboundVoice, buildAliasMap, formatSessionList } from "./protocol.js";

/** Route an inbound WeChat message to a DSH session. */
export async function handleMessage(this: WechatBridge, msg: WeixinMessage): Promise<void> {
  const from = msg.from_user_id ?? "";
  const text = extractText(msg);

  // Only process messages from the owner and text type.
  if (from !== this.config.userId) {
    this.log("ignoring non-owner message");
    return;
  }
  const hasInboundImages = extractInboundImages(msg).length > 0;
  const hasInboundVoice = extractInboundVoice(msg).length > 0;
  if (!text && !hasInboundImages && !hasInboundVoice) {
    this.log("empty message, skipping");
    return;
  }
  // Dedup by context_token.
  if (msg.context_token && this.recentContexts.has(msg.context_token)) {
    return;
  }
  if (msg.context_token) {
    this.recentContexts.add(msg.context_token);
    if (this.recentContexts.size > 1000) this.recentContexts.clear();
  }

  if (msg.context_token) this.lastContextToken = msg.context_token;
  this.log(`routing inbound message (${text.length} chars)`);
  const trimmed = text.trim();
  const roots = listLiveAgents(this.ctx);
  const aliases = buildAliasMap(roots);

  // ── 建人格的二次确认：回 Y 才真的建）──────────
  if (this.pendingBotCreate) {
    const fresh = Date.now() - this.pendingBotCreate.at < 5 * 60 * 1000;
    if (fresh && /^(?:y|yes|确认|确定|好|可以|建吧|建|行)$/i.test(trimmed)) {
      this.pendingBotCreate = null;
      this.log("@createBot confirmed");
      const made = await createBot(this.ctx);
      if (!made.ok || !made.bot) {
        await sendQueuedText.call(this, from, `创建失败：${made.error ?? "未知原因"}`, msg.context_token);
        return;
      }
      const created = this.ctx.agents.get(SessionId(made.bot.sessionId));
      if (created) registerChatTools(created, {
        sendText: (text) => sendTextToOwner.call(this, text),
        sendImage: (path) => sendImageToOwner.call(this, path),
        hostCtx: this.ctx,
      });
      await sendQueuedText.call(this, 
        from,
        `bot 已创建。\n人格文件：${made.bot.personaFile}\n现在直接说话就行（不用带 @）。`,
        msg.context_token
      );
      return;
    }
    // 没确认 → 丢弃待确认项，继续按正常消息处理
    this.pendingBotCreate = null;
  }

  // ── 多行收集：进行中时除 @send / @cancel 外全部进草稿；裸 /collect 目标=bot ──
  if (await routeCollectCommand.call(this, trimmed, msg, from)) return;

  // @ls — list sessions with aliases.
  if (/^@ls\b/i.test(trimmed) || trimmed.startsWith("[DSH-LIST]")) {
    this.log("matched @ls");
    const body = formatSessionList(roots, (a) => readSessionTitle(this.ctx, a));
    await sendQueuedText.call(this, from, body, msg.context_token);
    return;
  }

  // @help / @? / /help — 网关命令总览（不用带会话号；）
  // 刻意不接管裸 "help"，避免吞掉本来要发给会话的正常消息。
  if (/^(?:@help|@\?|\/help)$/i.test(trimmed)) {
    this.log("matched @help");
    await sendQueuedText.call(this, from, helpText.call(this), msg.context_token);
    return;
  }
  // ── 聊天 bot：@createBot（只建，删除走配置界面的说明）──
  if (/^@createBot\b/i.test(trimmed)) {
    this.log("matched @createBot");
    // bot 未就绪（没启用）时不做任何建 bot 动作
    if (!isChatBotReady(loadChatbotConfig())) {
      await sendQueuedText.call(this, from, CHATBOT_NOT_READY_HINT, msg.context_token);
      return;
    }
    if (activeBotEntry(loadChatbotConfig())) {
      await sendQueuedText.call(
        this,
        from,
        "bot 已存在。\n如果需要修改人格，请在插件配置里修改；如果要重建 bot，按配置界面里的「如何删除 bot？」清掉后再建。",
        msg.context_token
      );
      return;
    }
    // 二次确认：建 bot 会新开一个会话，回 Y 才真的建
    this.pendingBotCreate = { at: Date.now() };
    await sendQueuedText.call(this, from, "要创建 bot 吗？回 Y 确认（5 分钟内有效）。", msg.context_token);
    return;
  }

  // @<alias> 任务 — inject into the session with that alias.
  // Alias can be a number (1), s-prefixed (s1), or a full session id.
  const atMatch = trimmed.match(/^@(\S+)\s+([\s\S]*)/);
  if (atMatch) {
    const alias = atMatch[1].trim();
    const task = atMatch[2].trim();
    const sessionId = aliases.get(alias);
    if (!sessionId) {
      await sendQueuedText.call(this, 
        from,
        `找不到会话 @${alias}。\n发 @ls 查看可用会话。`,
        msg.context_token,
      );
      return;
    }
    const agent = this.ctx.agents.get(SessionId(sessionId));

    // ── 多行收集：@N /collect 开启（目标 = 会话 N）─────────────────────
    if (/^(?:\/collect|\/c)$/i.test(task)) {
      this.log("matched @N /collect");
      await openCollect.call(this, { kind: "session", sessionId, alias }, from, msg.context_token);
      return;
    }

    // ── Built-in DSH commands take priority ──────────────────────────────
    // If the message contains /agent., split by /agent. (not whitespace) so
    // JSON params with spaces stay intact. Custom commands in the same
    // message are discarded.
    if (task.includes("/agent.")) {
      if (!agent) {
        await sendQueuedText.call(this, from, `会话 @${alias} 未加载，无法执行内置命令。`, msg.context_token);
        return;
      }
      const results: string[] = [];
      const segments = task.split(/(?=\/agent\.)/);
      for (const seg of segments) {
        const s = seg.trim();
        if (!s.startsWith("/agent.")) continue; // leading junk before first /agent.
        const m = s.match(/^\/agent\.([a-zA-Z0-9_-]+)(?::([\s\S]*))?$/);
        if (!m) {
          results.push(`⚠️ 无法解析：${s.slice(0, 40)}`);
          continue;
        }
        const cmdName = m[1]!.toLowerCase();
        const params = (m[2] ?? "").trim();
        this.log(`matched @${alias} /agent.${cmdName}`);
        results.push(await runAgentCommand.call(this, agent, cmdName, params));
      }
      await sendTextChunked.call(this, from, results.join("\n\n"), msg.context_token);
      return;
    }

    // ── Custom commands: whitespace chain ────────────────────────────────
    // Each token starting with "/" is one self-contained zero-arg command
    // (e.g. /cmd.example /flag.level). All tokens execute in order and
    // the results are merged.
    const tokens = task.split(/\s+/).filter(Boolean);
    if (tokens[0]?.startsWith("/")) {
      const results: string[] = [];
      for (const tok of tokens) {
        if (!tok.startsWith("/")) {
          results.push(`⚠️ 无法识别：${tok}`);
          continue;
        }
        const r = await dispatchCustomCommand.call(this, agent, tok, sessionId);
        results.push(r);
      }
      await sendTextChunked.call(this, from, results.join("\n\n"), msg.context_token);
      return;
    }

    this.log(`matched @alias -> session`);
    await inject.call(this, sessionId, task, text, from, msg.context_token);
    return;
  }

  // ── 不带 @ 的普通消息 → 极简聊天人格）──────────────
  // 带了 @ 的（@ls/@N/@help/@createBot…）上面全部处理完并 return 了，
  // 走到这里的都是「纯聊天」。未启用/未建人格时保持原行为（落到 legacy 分支）。
  {
    const chatConfig = loadChatbotConfig();
    const bot = activeBotEntry(chatConfig);
    if (chatConfig.enabled && bot) {
      this.log("chat bot: message queued");
      // 入队后立刻返回：主轮询继续收下一条，bot 慢慢回
      const job = { from, text: trimmed, msg };
      // 队列里还有活 → 先回一句，免得用户以为通道挂了（同一批排队只提示一次）
      if (this.pendingChatJobs > 0 && !this.queueNoticeSent) {
        this.queueNoticeSent = true;
        void sendTextToOwner.call(this, "（我还在忙上一个任务，稍等一下下）").catch(() => {
          // 提示发不出去不影响主流程
        });
      }
      // 并入合并窗口（只处理最新一条；窗口内的多条不逐条跑）
      const hasMedia = extractInboundImages(job.msg).length > 0 || extractInboundVoice(job.msg).length > 0;
      const last = this.chatMergeBuffer[this.chatMergeBuffer.length - 1];
      if (last) {
        // 补发修正：后到的覆盖先到的——用户改主意时旧内容不该再被当成指令
        last.dropped = (last.dropped ?? 0) + 1;
        last.text = job.text;
        last.from = job.from;
        // 媒体消息单独保留：后一条若不带图，不能把带图那条顶掉
        if (hasMedia) last.mediaMsg = job.msg;
        if (!last.mediaMsg) last.msg = job.msg;
      } else {
        this.chatMergeBuffer.push({
          from: job.from,
          text: job.text,
          msg: job.msg,
          ...(hasMedia ? { mediaMsg: job.msg } : {}),
        });
      }
      this.pendingChatJobs = this.chatMergeBuffer.length;

      // 只发图没配字 → 多等一会儿，让用户把描述补上
      const current = this.chatMergeBuffer[this.chatMergeBuffer.length - 1];
      const waitingForCaption =
        !!current?.mediaMsg && !current.text.trim() && extractInboundImages(current.mediaMsg).length > 0;
      const windowMs = waitingForCaption
        ? IMAGE_WAIT_WINDOW_MS
        : CHAT_MERGE_WINDOW_MS;

      if (this.chatMergeTimer) clearTimeout(this.chatMergeTimer);
      this.chatMergeTimer = setTimeout(() => {
        this.chatMergeTimer = null;
        const merged = this.chatMergeBuffer.splice(0, this.chatMergeBuffer.length);
        const one = merged[0];
        this.pendingChatJobs = 0;
        this.queueNoticeSent = false;
        if (!one) return;
        void handleChatQueued.call(this, one).catch((err) => {
          this.logWarn("聊天消息处理失败（详情见会话日志）", err);
        });
      }, windowMs);
      return;
    }
  }

  // Legacy [DSH:session-xxx] / [DSH] syntax (keep for compatibility).
  const targetedMatch = trimmed.match(/^\[DSH:(session-[a-fA-F0-9-]+)\]\s*([\s\S]*)/);
  if (targetedMatch) {
    const sessionId = targetedMatch[1];
    const task = targetedMatch[2].trim();
    this.log("matched session-id");
    await inject.call(this, sessionId, task, text, from, msg.context_token);
    return;
  }

  if (trimmed.startsWith("[DSH]")) {
    this.log("matched [DSH] (default)");
    const task = trimmed.replace(/^\[DSH\]\s*/, "").trim();
    await inject.call(this, null, task, text, from, msg.context_token);
    return;
  }

  this.log("not a DSH command, ignoring");
}
