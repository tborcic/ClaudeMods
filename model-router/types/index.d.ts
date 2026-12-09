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
  /** The model the call runs on; null when the router set none (the agent's own or the default). */
  model: string | null
  outcome: Outcome
  /** One short reason, for example "design/review keyword". */
  why: string
}

declare module 'claude-code' {
  interface PluginState {
    'model-router': {
      /** Calls that ran, newest last, for the dashboard. */
      decisions: Shaped<Decision[]>
      /** Rewritten calls that have not run yet; one sent again claims its entry. */
      pending: Shaped<Decision[]>
    }
  }
}
