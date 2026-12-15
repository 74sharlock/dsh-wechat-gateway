/**
 * 聊天机器人的对外门面。
 *
 * 实现已按职责拆到 chatbot/ 子目录；这里只做统一出口，
 * 外部（wechat.ts / index.ts）继续从 "./chatbot.js" 引，不用关心内部结构。
 */
export * from "./chatbot/types.js";
export * from "./chatbot/config.js";
export * from "./chatbot/memory.js";
export * from "./chatbot/contacts.js";
export * from "./chatbot/prompt.js";
export * from "./chatbot/image-search.js";
export * from "./chatbot/agent.js";
export * from "./chatbot/bot.js";
export * from "./chatbot/model-capability.js";
export * from "./chatbot/tools.js";
