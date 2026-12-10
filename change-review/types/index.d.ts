/** Whether the change edited a file that existed or created a new one. */
export type Kind = 'modified' | 'added'

/** `failed` means the review itself could not be done, not that the code is bad. */
export type Verdict = 'ok' | 'issues' | 'failed'

/** One reviewed file: everything Claude changed in it during one turn. */
export type Review = {
  /** When the review finished, in ms. */
  at: number
  kind: Kind
  /** The tool that made the change: `Edit`, `Write`, `Bash` or `PowerShell`. */
  tool: string
  /** The file's name without its folder. */
  file: string
  verdict: Verdict
  /** What the review found, one short line each; empty when the verdict is ok. */
  findings: string[]
  /** The model that reviewed it. */
  model: string
  /** True when these findings were sent back to Claude as a prompt. */
  fedBack: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'change-review': { reviews: Shaped<Review[]>; isReviewing: boolean; chosenModel: string | null; queued: number }
  }
}
