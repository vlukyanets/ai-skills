/** Whether this conversation hands off instead of compacting. */
export type AutoMode = boolean

declare module 'claude-code' {
  interface PluginState {
    handoff: { auto: AutoMode }
  }
}
