declare module 'claude-code' {
  interface PluginState {
    'prompt-polish': { original: string | null; isBusy: boolean }
  }
}
export {}
