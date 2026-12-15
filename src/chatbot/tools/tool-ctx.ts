/** agent.ctx.tools 的最小类型：13 个工具只用得到 register。 */
export interface ToolRegisterApi {
  register: (spec: unknown) => () => void;
}
