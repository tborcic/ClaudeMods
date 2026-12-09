# ClaudeMods

Small mods for Claude Code. Each folder is one mod: `.claude-plugin/plugin.json`, `hooks/hooks.json` and a hooks module.

## Mods

### model-router

Chooses a model (haiku, sonnet or opus) for each subagent task.

- Adds a short rule to the system prompt telling Claude to set the Agent tool's `model` when it delegates.
- If an Agent call has no `model`, it picks one: keyword rules first (design or review words go to opus, short read-only lookups to haiku), then a Haiku classifier.
- Leaves alone calls that already set a `model`, `fork` agents, and the agent types in the skip list.
- Shows `routed: <tier>` in the status line.
- `/model-router` opens a dashboard: whether the router is on, headline counts (started, routed, chosen by Claude, left alone), a bar chart of the models used, and the latest decisions with the reason for each. It keeps the latest 300 decisions of the session (the header says so once the list is full), and `Clear` empties the list. A call is counted only once it has run.

Options: route on/off, agent types left alone (default `scout,builder`), keyword rules on/off, dashboard on/off (off stops recording and `/model-router` says so), overview line on/off, log file on/off.

Under auto permission mode, a rewritten call may need to be sent a second time before it runs. The second send is counted once, with the decision that rewrote it.

`model-router` also shows one line above the prompt, below the other mods' lines: router on or off, subagents counted and routed, and how many ran on haiku, sonnet and opus (for example `Router on · 12 subagents, 9 routed · haiku 6 · sonnet 3 · opus 3 · /model-router`). A `routed: <tier>` note also shows in the status line for a moment. It reads the same counts as the dashboard.

### prompt-polish

A button above the prompt box that rewrites your rough draft into a clearer one.

- `Improve prompt` replaces the draft in the box. It does not send it; you review and send.
- `Undo` restores the original draft. It goes away once you send a prompt.
- `/polish some rough text` rewrites the text after the command. With nothing after it, it uses the draft in the box, but a slash command may clear the box first, so the button is the reliable route.
- A rewrite that hits the length cap is thrown away and your draft is kept. Both the button and `/polish` follow the show-button setting.
- `Suggest prompt` drafts a next prompt from the assistant's latest reply and puts it in the box for you to edit or send. The box's earlier text is kept for `Undo`. The reply is sent to the chosen model, and nothing is written to the log but counts.
- `Improve with context` rewrites your draft using the assistant's latest reply, so vague words like "that" or "the second one" become specific. Examples: after a reply listing options 1 to 3, "do the second one" becomes "Implement option 2 from your last reply: add the retry wrapper in client.ts"; after a reply reporting a failing test, "fix it" becomes "Fix the failing parseDate test you reported by handling empty strings". It uses the same model setting as `Improve prompt`; `Undo` restores your draft.
- Hotkeys `i`, `s`, `c` and `u` work while the band above the prompt has focus.

Options: show the button on/off, show Suggest prompt and Improve with context on/off, model for the rewrite and a separate model for Suggest prompt (haiku, sonnet or opus; both default to haiku), log file on/off.

### usage-glance

One compact line above the prompt: context fill (percent and tokens), each plan-limit window with its reset time, session cost and prompt-cache state. `/glance` opens a pane (`/usage` is a built-in command) with every figure the engine has: the context by category, memory files, MCP tools, system tools and prompt sections (heaviest entries that fit), plan limits, cost, cache details and the last response's token counts. Context is measured against the window auto-compact uses, which can be smaller than the model's (a `modelSettings` `autoCompactWindow`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` or the account can lower it); the model window is shown beside it. Colours turn amber at 70% and red at 90%.

Options: usage line on/off, `/glance` pane on/off, log file on/off. Known limits: cost is the engine's estimate, not the bill; limits are empty off a subscription; figures update when the engine reports a change, so context shows after the first response.

## Logs

Each mod writes its own log, `mod-logs/<mod>.log` inside the Claude config folder (`~/.claude`), newest line last, cut back to about 200,000 characters. A line is a timestamp, the first 8 characters of the session ID in brackets (so sessions sharing a log can be told apart), and a short event: loaded, every agent call and the decision, every skip and failure, every rewrite and its length. Task descriptions and draft text are never written. Each mod has a "Write a log file" option (on by default). The same lines also go to Claude Code's debug log.

## Installing

Mods load from the mods folder of a session, `~/.claude/dev-mods/<session-id>/`, once mod hot-reloading is on for that session. The folder is named after the session ID, so after a session ID changes (for example resuming in a new session), copy the mod folders into the new one.

To load a mod without the session folder, start Claude Code with `--plugin-dir <mod folder>`.

## Notes

- The engine writes `.claude-plugin/types/` and `tsconfig.json` into a loaded mod. They are generated and kept out of git.
- A function that is passed the engine handle `$` must be declared at the top level of the module file (or imported), not inside `register`; otherwise the engine refuses the change and keeps the earlier version running.
- Not tested: `/polish`, the hotkeys, and `Suggest prompt` (new).
