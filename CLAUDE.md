# ClaudeMods

Mods (plugins that change Claude Code's own behaviour or interface), one folder each. `README.md` is the user-facing description; this file is for working on the code.

## Layout

```
<mod>/.claude-plugin/plugin.json   name, version, description, "types", "userConfig" (settings)
<mod>/hooks/hooks.json             { "modules": ["./register.tsx"] }   one path only
<mod>/hooks/register.tsx           export const register: Register = (on, options) => { ... }
<mod>/hooks/bar.tsx, order.mjs     line arrows and the Details pane frame; identical in all four mods
<mod>/types/index.d.ts             contract for the mod's saved state (PluginState) and its shared types
```

- `model-router`: picks haiku, sonnet or opus for subagents (keyword rules, then a Haiku classifier), skips agents that keep their own model, and records each decision for the `/model-router` dashboard pane.
- `prompt-polish`: `Improve`, `Improve C` and `Suggest` buttons above the prompt box, `Undo`, and `/polish`.
- `usage-glance`: one-line usage band above the prompt (context, plan limits, cost, cache) kept fresh by the `session.measure` hook, and `/glance` for a pane (the name `/usage` is the built-in and is refused) with every figure from `$.session.usage({ breakdown: 'summary' })`. The band reads the saved snapshot; the pane asks the engine at render time (a render only reads).
- `change-review`: queues each `Edit` and `Write` that ran, and each source file a `Bash` or `PowerShell` command changed (a second `tool.call` hook lists the project's files via `$.fs.list` before and after, skips read-only commands, skips bulk changes over 12 files, and turns itself off for a session when the project is too big to list; `scan`, `isReadOnly`, `salvage` and `gitDiff` are top-level helpers because they take `$`), a review answer cut off at 1,500 tokens is retried once at 3,000 then salvaged, (`tool.call`, matcher `{ tool: ['Edit', 'Write'] }`, queued only after `next` shows no deny and no `isError`), then at `turn.complete` of the main loop reviews each changed file once and sends the findings back with `$.prompt.submit` (not awaited: it waits for idle, which comes after the hook returns). The loop guard is `rounds`: at most 2 sends per user prompt, reset in a `prompt.submit` hook when the origin is not this plugin. A write over an existing file counts as a modification; a write to a new path is added code. Review is one awaited `$.model.complete` per file that must answer JSON; a failed review is stored as `failed`, never as clean, never sent back, and never blocks an edit. The queue is a module variable, so a reload drops it. Band above the prompt plus `/changes` pane. State keeps only the file's base name and the findings; the log never has file names, code or findings.
- `hooks/bar.tsx` and `hooks/order.mjs` are copied, not shared, because a mod installs as one folder. Change one, copy it to the other three, and run `node --test tests/order.test.mjs`, which also checks the copies match. A new mod line must be added to `DEFAULT` in `order.mjs`.
- Each mod draws one pane, with its own name as the pane id: it builds its body and returns `detailsPane($, ui, body)`, which adds the description, recent log lines and settings. `Details` and the mod's slash command open that pane.
- The engine generates `.claude-plugin/types/` and `tsconfig.json` inside a loaded mod. They are git-ignored; do not commit or hand-edit them.

## How a mod gets loaded (read this first)

First check `CLAUDE_CODE_PLUGIN_DIRS`. If it names the folders of this repo (set up with `install.ps1 -Live`), the engine loads and watches them directly: edit, let the turn end, read the reload notice. Copy nothing. If it names `~/.claude/claudemods/`, run `install.ps1` after an edit.

Otherwise the repo is the source of truth, but the engine does not load from here. It loads from `~/.claude/dev-mods/<session-id>/<mod>/`, where `<session-id>` is the current session's ID.

1. Edit the files here.
2. Copy `.claude-plugin/plugin.json`, `hooks/*` and `types/index.d.ts` into the live folder, then `cmp` each file to confirm they match. When a file is renamed or deleted here, delete it from the live folder too.
3. The mod reloads when the turn ends. The top of the conversation shows a one-line notice per mod: "now loaded", or an error that names the reason.
4. A change the engine refuses leaves the earlier version running, and the notice says so. Read the notice before assuming the new code is live.

The session ID changes when a session is restarted or resumed, and the old folder is no longer watched. Loading the `plugin-authoring` skill prints the current folder. After a change of ID, copy every mod into the new folder. A leftover folder from an old ID does no harm.

Mod hot-reloading must be on for the session. Where it is off, start Claude Code with `--plugin-dir <mod folder>`.

## Engine rules learned the hard way

- In the desktop app `$.config.list()` holds no plugin rows (only the engine's own), so `$.config.set` cannot change a mod's settings. Each mod calls `useSettings(options, apply)` in `register` and `loadSettings($)` in `session.start` (both in `bar.tsx`): changes made in `Details` are saved in `$.store` and laid over `options`. Read settings from the variables `apply` sets, never from `options` directly.
- `$` (the engine handle) may only be passed to a function declared at the top level of the module file (a function declaration, or a const bound to one) or imported. A helper declared inside `register` makes the engine refuse the whole file. Put such helpers above `register` and pass any values they need as arguments.
- JSX needs a `.tsx` module. Elements come from `$.ui.resolve(e)`: `const { Box, Text, Button, Progress } = $.ui.resolve(e)`.
- Saved values live in `$.state`: declare them in `types/index.d.ts` under the mod's name, create them with `atom(...)` and use `read` / `update` from `claude-code`. A render hook never writes; write from a handler or another event. When a stored value's fields change, change the atom's `shape` tag (`decisions-1` to `decisions-2`), or the old stored value is declined.
- A `userConfig` string field with `options` becomes a picker in settings.
- A pane opened by a command or a button press is placed at any width. One opened unasked (for example at `session.start`) waits undrawn on a narrow window. Open panes from `command.run`.
- A mod's slash command is registered in `session.start` with `$.command.register` and answered by a `command.run` hook.
- A slash command may clear the prompt box before it runs, so a command that reads the draft can find it empty. `prompt-polish` relies on the button for that reason.
- Under auto permission mode, an Agent call the router rewrites is blocked once and must be sent again exactly as rewritten. The resend arrives with its model already set. `model-router` therefore counts a call only after `next` shows it ran (no `deny`, no `isError`), parks a rewritten call in the `pending` state until then, and lets a model-set call claim a matching pending entry from the last 120 seconds, so the resend keeps the decision that rewrote it. A model-set call whose routed decision was already counted in that window is not counted again (this covers a block that happens after the hook has finished). Keep this in step when changing how decisions are recorded.
- A reload keeps `$.state` but drops any work in flight, so clear "busy" style flags in `session.start` (`prompt-polish` does this for `isBusy`).
- `$.model.complete` takes `timeoutMs` and returns `usage.output_tokens`; a reply whose output tokens reach `maxTokens` was cut off.

## Checking a change

- Each mod logs to `~/.claude/mod-logs/<mod>.log` (option "Write a log file", on by default). Read those files after a test to see what the mod did: load line, each decision, skips, failures. The engine has no append, so the mod reads the file, adds a line and writes it back, through a promise queue so its own writes never overlap. Log names, models, reasons and lengths only, never task or draft text. Route new log lines through the mod's `note($, text)`. Each line carries the first 8 characters of the session ID in brackets, taken from the transcript path, because every session appends to the same file.
- The `claude` CLI is not installed on this machine, so `claude plugin validate`, `claude plugin test` and `tsc -p` are not available. Verification is: sync, let the turn end, read the load notice, then use the feature.
- Test `model-router` with small subagents that need no tools (for example "Review task: reply with the single word done" should be routed to opus, "Search for the word cat in this sentence" to haiku). Ask the subagent for its model ID to confirm what it ran on.
- The default skip list names `scout` and `builder`. Those agent types come from another project's `.claude/agents` and are not available here, so "left alone" is not easy to trigger by hand.
- `/polish` and the hotkeys `i` and `u` on `prompt-polish` have never been tried.

## Conventions followed so far

- Every feature has a setting in `userConfig`, on by default, and the code checks it each time it acts.
- Every skip and every failure is logged with `$.ui.log(text, { to: 'debug' })`. No silent `catch`. Log lengths and names, never the user's prompt text.
- Text shown to the user is short: one line.
- Docs and comments use generic names; no personal paths, names or database names.
- Bump `version` in `plugin.json` when behaviour changes, and keep `README.md` in step (commands, options, known limits).

## Git

- The remote is `origin` (GitHub, public), and `master` tracks `origin/master`. Do not push unless asked.
- Commit style: short subject, blank line, one `- ` bullet per change.
- Git prints LF-to-CRLF warnings on Windows. They are harmless.
