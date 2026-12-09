/** How the router came to a decision about one subagent call. */
export type Outcome = 'rule' | 'classifier' | 'claude' | 'left-alone'

/** One subagent call the router looked at. */
export type Decision = {
  /** When it happened, in ms. */
  at: number
  /** The agent type, or `default` when the call named none. */
  agent: string
  /** The task description, cut short. */
  task: string
  /** The model the call runs on; null when the agent keeps its own. */
  model: string | null
  outcome: Outcome
  /** One short reason, for example "design/review keyword". */
  why: string
}

declare module 'claude-code' {
  interface PluginState {
    'model-router': { decisions: Shaped<Decision[]> }
  }
}
