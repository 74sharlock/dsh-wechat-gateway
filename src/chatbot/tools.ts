/**
 * 聊天 bot 的工具集注册。
 *
 * 能力开关在这里落地：被关掉的能力不注册工具，模型就连"有这个工具"都看不到。
 * 只在提示词里写"不要用"是不够的——工具还在，模型照样能调。
 */
import type { Agent } from "@deepseek-ai/dsh-agent";

export * from "./types.js";
export * from "../chatbot/memory.js";
export * from "../chatbot/config.js";
export * from "../chatbot/contacts.js";
export * from "../chatbot/prompt.js";
export * from "../chatbot/image-search.js";
export * from "../chatbot/agent.js";
export * from "../chatbot/bot.js";
import type { ChatToolDeps } from "./types.js";

import { flag, runtimeDefaults } from "./config.js";
import { registerChatSend, registerNotifySession, registerRemind } from "./tools/chat.js";
import { registerRemember, registerRecall } from "./tools/memory.js";
import { collectToolCatalog, resolveAllowlist } from "./tool-catalog.js";
import { officialToolNames } from "./official-tools.js";
import {
  registerFindImages,
  registerLookImage,
  registerDeleteImage,
  registerSendImage,
  registerSaveImage,
} from "./tools/images.js";

/** agent → 已装工具集的注销函数 + 当时的能力组合。 */
const chatToolsInstalled = new WeakMap<object, { dispose: () => void; signature: string }>();

/**
 * 当前能力组合的指纹。
 *
 * 为什么要它：开关改了（联网搜索、允许派活、长期记忆）必须**立刻生效**，不能让用户
 * 重启实例。指纹变了就拆掉重装，没变就什么都不做——比每轮重建便宜得多。
 */
function toolSignature(): string {
  const tools = (runtimeDefaults.botTools ?? []).join(",");
  return [flag("memory", true), flag("allowDispatch", false), tools].join("|");
}

/**
 * 只在图形界面上有意义、微信端用户看不见的工具。
 *
 * `ask_user_question` 会把问题渲染成一张卡片等人点选，而微信用户根本看不到这张卡，
 * 只会觉得 bot 卡住了。人格要问什么，直接 chat_send 发一句话问就行。
 */
const UI_ONLY_TOOLS = ["ask_user_question"];

/**
 * 把这些工具从当前 agent 上摘掉。
 *
 * 优先用作用域限制（restrict：连工具名都不出现在模型眼前）；如果宿主这个版本不
 * 支持、或名字对不上而抛错，就退回 guard（拦住执行）——至少不让它卡住一整轮。
 */
function blockUiOnlyTools(agent: Agent, disposers: Array<() => void>): void {
  const tools = (agent as unknown as {
    ctx?: {
      tools?: {
        restrict?: (filter: { allow?: string[]; deny?: string[] }) => () => void;
        guard?: (fn: (call: { name?: string }) => string | undefined) => () => void;
      };
    };
  }).ctx?.tools;
  if (!tools) return;
  if (typeof tools.restrict === "function") {
    try {
      disposers.push(tools.restrict({ deny: UI_ONLY_TOOLS }));
      console.log(`[gateway] 人格会话已屏蔽界面专属工具：${UI_ONLY_TOOLS.join(",")}`);
    } catch (err) {
      console.warn(`[gateway] 工具限制不可用，改用执行拦截：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // 即使限制生效也再挂一道 guard：万一将来某个工具的注册层级绕过了限制，
  // 至少不会让微信用户对着一张看不见的问答卡片干等一整轮。
  if (typeof tools.guard === "function") {
    try {
      disposers.push(
        tools.guard((call) =>
          UI_ONLY_TOOLS.includes(String(call?.name ?? ""))
            ? "微信端看不到问答界面，请直接用 chat_send 向用户提问"
            : undefined
        )
      );
      console.log(`[gateway] 已挂执行拦截：${UI_ONLY_TOOLS.join(",")}`);
    } catch {
      /* guard 也挂不上就只能靠提示词兜着 */
    }
  }
}

/**
 * 按用户勾选放开宿主工具。
 *
 * restrict 只作用于「继承来的全局工具」，本插件注册在 bot 自己作用域里的工具
 * （发消息、记记忆、发图）不受影响，所以白名单里只需要列宿主工具。
 *
 * 拿不到宿主工具表时不做限制——宁可保持原样，也不要因为读不到清单把 bot 限死。
 */
function applyToolAllowlist(agent: Agent, deps: ChatToolDeps, disposers: Array<() => void>): void {
  const catalog = collectToolCatalog(deps.hostCtx, [agent]);
  if (catalog.length === 0) {
    console.warn("[gateway] 读不到宿主工具清单，跳过 bot 工具白名单");
    return;
  }
  if (officialToolNames().size === 0) {
    console.warn("[gateway] 拿不到官方工具清单，跳过 bot 工具白名单");
    return;
  }
  const selected = runtimeDefaults.botTools;
  const allow = resolveAllowlist(catalog, selected).filter((name) => !UI_ONLY_TOOLS.includes(name));
  const tools = (agent as unknown as {
    ctx?: { tools?: { restrict?: (filter: { allow?: string[]; deny?: string[] }) => () => void } };
  }).ctx?.tools;
  if (typeof tools?.restrict !== "function") return;
  if (allow.length === 0) {
    if (!Array.isArray(selected) || selected.length === 0) {
      // 没有用户选择、默认也算不出能放行的工具：当拿不到清单处理，不要全屏蔽
      console.warn("[gateway] 算不出默认可放行的工具清单，跳过 bot 工具白名单");
      return;
    }
    // 全部不勾：把所有宿主工具挡在外面，只留 bot 自己的工具
    disposers.push(tools.restrict({ deny: catalog.map((entry) => entry.name) }));
    console.log("[gateway] bot 未勾选任何宿主工具，已全部屏蔽");
    return;
  }
  try {
    disposers.push(tools.restrict({ allow }));
    console.log(`[gateway] bot 工具白名单已生效：${allow.length} 个`);
  } catch (err) {
    console.warn(`[gateway] bot 工具白名单生效失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export function registerChatTools(agent: Agent, deps: ChatToolDeps): () => void {
  const key = agent as unknown as object;
  const installed = chatToolsInstalled.get(key);
  if (installed) return installed.dispose;
  const tools = (agent as unknown as {
    ctx: { tools: { register: (definition: unknown) => () => void } };
  }).ctx.tools;
  const disposers: Array<() => void> = [];

  // 问答卡片这类只在 GUI 上有意义的工具，人格会话一律摘掉
  blockUiOnlyTools(agent, disposers);

  // chat_send 与 remind 是聊天本身，恒有。
  disposers.push(registerChatSend(tools, deps, agent));
  disposers.push(registerRemind(tools, deps, agent));

  // 长期记忆关掉后，既不再注入 MEMORY.md，也不该再让人格写新记忆
  if (flag("memory", true)) {
    disposers.push(registerRemember(tools, deps, agent));
    disposers.push(registerRecall(tools, deps, agent));
  }

  // 派活默认关：让 bot 指挥用户其它会话是安全边界，用户显式打开才注册
  if (flag("allowDispatch", false)) {
    disposers.push(registerNotifySession(tools, deps, agent));
  }

  // 图片：恒开（不设开关），收发都有上传/下载成本，界面里提示即可
  {
    disposers.push(registerFindImages(tools, deps, agent));
    disposers.push(registerLookImage(tools, deps, agent));
    disposers.push(registerDeleteImage(tools, deps, agent));
    disposers.push(registerSendImage(tools, deps, agent));
    disposers.push(registerSaveImage(tools, deps, agent));
  }

  // 用户勾选的宿主工具：用白名单只放开这些，其余（含其它插件带来的）一律不可见
  applyToolAllowlist(agent, deps, disposers);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    // 从登记表里删掉：插件热重载 / 会话销毁后，下一次投递能重新注册回来
    chatToolsInstalled.delete(key);
    for (const one of disposers) one();
  };
  chatToolsInstalled.set(key, { dispose, signature: toolSignature() });
  return dispose;
}

/**
 * 用前自检：人格工具是否齐全、是否与当前开关一致；不一致就拆了重装。
 *
 * 为什么要自检：注册只挂在「插件启动」和「会话创建」两个时机上。插件热重载会先把
 * 所有工具摘掉，已开着的 bot 会话再也拿不回来（模型调用一律 unknown tool，只能重启）；
 * 用户改能力开关也需要立刻生效。改成投递前按指纹校验，两种问题一起解决。
 */
export function ensureChatTools(agent: Agent, deps: ChatToolDeps): void {
  const key = agent as unknown as object;
  const installed = chatToolsInstalled.get(key);
  const signature = toolSignature();
  if (installed && installed.signature === signature) return;
  // 没有（热重载/会话重建后）或能力组合变了（用户刚改了开关）：都拆了重装
  if (installed) {
    chatToolsInstalled.delete(key);
    installed.dispose();
    console.log(`[gateway] 能力开关变化，已重装人格工具（${signature}）`);
  } else {
    console.log("[gateway] 投递前自检：人格工具已补注册");
  }
  registerChatTools(agent, deps);
}
