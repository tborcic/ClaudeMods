declare module 'claude-code' {
  interface PluginState {
    'prompt-polish': { original: string | null; isBusy: boolean; isSuggesting: boolean }
  }
}
export {}
