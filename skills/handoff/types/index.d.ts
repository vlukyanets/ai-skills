/**
 * Whether this conversation hands off instead of compacting. Null, or never set:
 * as `/handoff auto always` says for every conversation.
 */
export type AutoMode = boolean | null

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
