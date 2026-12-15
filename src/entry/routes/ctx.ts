/** Web 端点共享上下文：把所有端点都要用的东西一次准备好传进去。 */
import type { Context } from "@deepseek-ai/cordis";
import type { WebRoutesDeps } from "../web-routes.js";

export type RouteHandler = (req: any, res: any) => Promise<void>;
export type WrapFn = (fn: RouteHandler) => RouteHandler;

export interface RouteCtx {
  deps: WebRoutesDeps;
  ctx: Context;
  currentConfig: () => any;
  botDir: () => string;
  currentBot: () => any;
  wrap: WrapFn;
}
