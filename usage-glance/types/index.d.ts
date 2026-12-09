// What the mod keeps in `$.state`: the last measurement the engine reported.
export type Limit = { kind: string; percentUsed: number; resetsAt: string | null }

export type Snapshot = {
  at: number
  tokens: number | null
  window: number
  // Where auto-compact runs, which can be below `window` (a setting or the account lowers it).
  compactAt: number | null
  compactWindow: number | null
  compactSource: string | null
  percent: number | null
  limits: Limit[]
  usd: number | null
  hasUnknownPrice: boolean
  cacheWarm: boolean | null
  cacheExpiresAt: number | null
  cacheTtl: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'usage-glance': { snapshot: Shaped<Snapshot | null> }
  }
}
