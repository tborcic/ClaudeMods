declare module 'claude-code' {
  interface PluginState {
    'prompt-polish': { original: string | null; isBusy: boolean; isSuggesting: boolean; isContexting: boolean; chosenModel: string | null }
  }
}
export {}
