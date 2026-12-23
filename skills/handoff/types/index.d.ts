/** Whether this conversation hands off instead of compacting. */
export type AutoMode = boolean

/** Background work of the main conversation. Subagents come from the engine's own list. */
export type RunningTask = {
  id: string
  /** `shell`, `monitor`, `workflow`, or another type the engine names. */
  type: string
  description: string
  command?: string
  output?: string
}

declare module 'claude-code' {
  interface PluginState {
    handoff: { auto: AutoMode; running: readonly RunningTask[] }
  }
}
