/** 聊天模块的通用小工具。 */

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
