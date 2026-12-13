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
- A `Model` dropdown at the end of the band picks haiku, sonnet or opus for `Improve prompt`, `Improve with context` and `/polish`. The pick lasts for the session and wins over the setting; `Suggest prompt` keeps its own setting.
- Hotkeys `i`, `s`, `c` and `u` work while the band above the prompt has focus.

Options: show the button on/off, show Suggest prompt and Improve with context on/off, model for the rewrite and a separate model for Suggest prompt (haiku, sonnet or opus; both default to haiku), log file on/off.

### usage-glance

One compact line above the prompt: context fill (percent and tokens), each plan-limit window with its reset time, session cost and prompt-cache state. `/glance` opens a pane (`/usage` is a built-in command) with every figure the engine has: the context by category, memory files, MCP tools, system tools and prompt sections (heaviest entries that fit), plan limits, cost, cache details and the last response's token counts. Context is measured against the window auto-compact uses, which can be smaller than the model's (a `modelSettings` `autoCompactWindow`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` or the account can lower it); the model window is shown beside it. Colours turn amber at 70% and red at 90%.

Options: usage line on/off, `/glance` pane on/off, log file on/off. Known limits: cost is the engine's estimate, not the bill; limits are empty off a subscription; figures update when the engine reports a change, so context shows after the first response.

### change-review

Reviews the code Claude changes, once the turn is over. Each `Edit` or `Write` is queued as it runs, and so is every source file a `Bash` or `PowerShell` command changes (see below). When Claude finishes its answer a model (opus by default) reviews every changed file once, over all its changes in that turn, and reports real problems: bugs, unhandled errors, missed edge cases, security holes, leftovers. Both cases are covered: an **edit to an existing file** (the edits, plus the file as it stands after them) and **newly added code** (the whole new file). A change that was denied or failed is not queued.

- **Shell commands.** Claude often rewrites files with a script (`python`, `sed -i`, `Set-Content`) instead of `Edit` or `Write`. Before each such command the mod lists the project's source files with their size and time, and lists them again after it; files that are new or changed are queued, and the review gets `git diff HEAD` for them when the project is a git repository (else the file as it stands). Noise is kept down: commands that only read (`ls`, `cat`, `grep`, `git status`, `Get-Content`...) are not scanned; only source files are listed (not data, docs, lock, minified or `.d.ts` files, nor build, dependency or hidden folders, nor files over 300 KB); a command that changes more than 12 files (formatter, `git checkout`, install, build) is logged and skipped with a short toast, not reviewed; a file Edit or Write already queued is not queued twice; at most 40 files wait for the turn's end and 6 are reviewed; a project with over 6,000 source files, or one that takes over 1.5 s to list, is left alone for the session (logged once).

- **Findings go back to Claude.** When a review finds issues, the mod sends them to Claude as a prompt ("An automatic review of the code you just changed found possible problems..."), so it checks each one and fixes the real ones. This repeats at most twice for each prompt of yours, so Claude and the review cannot loop. A prompt you type starts the count again.
- One line above the prompt: `Review on  4 ✓3 ⚠1 last sent to Claude  [Details]  Model [opus]`, plus `reviewing…` while reviews run and `N queued` while changes wait for the end of the turn.
- `/changes` opens a pane: a usage line for the session (reviews, input and output tokens the review calls used, retries, failures), counts (reviewed, edited files, new files, with issues), then each review with its time, kind, file, findings and a `sent to Claude` tag.
- A review that cannot run is shown as `✗`, never as clean, and is never sent to Claude. The edit itself is never blocked or changed. A turn you interrupt, or that ends in an error, is not reviewed.

- **Cut-off answers.** The review's answer limit is 1,500 tokens (it was 700, which failed on larger files). A cut-off answer is retried once with a 3,000-token limit and a request to be brief; if that is cut off too, the findings that arrived whole are kept, and only an answer with none is shown as `✗`. The prompt now says the answer must start with `{`, which keeps it short.

Options: review on/off, existing-code edits on/off, new code on/off, shell commands on/off, send findings back on/off, review line on/off, `/changes` pane on/off, model for the review (opus, sonnet or haiku), log file on/off. A `Model` dropdown at the end of the band changes the model for the rest of the session and wins over the setting. Known limits: each reviewed file is one model call, counted in the session cost (up to 6 files a turn); long code is cut in the middle (8,000 characters of the file, 1,500 per edit); a review is a model's opinion, not a test; reviews cover `Edit`, `Write` and shell commands (not notebook edits); a shell command that runs in the background, and anything that changes files after its command returns, is not seen; two commands that overlap in time can be blamed for each other's files; a file outside the project folder is not listed; a sent prompt appears in the conversation as a message from the plugin and starts a new turn, which may itself be reviewed.

## Logs

Each mod writes its own log, `mod-logs/<mod>.log` inside the Claude config folder (`~/.claude`), newest line last, cut back to about 200,000 characters. A line is a timestamp, the first 8 characters of the session ID in brackets (so sessions sharing a log can be told apart), and a short event: loaded, every agent call and the decision, every skip and failure, every rewrite and its length. Task descriptions and draft text are never written. Each mod has a "Write a log file" option (on by default). The same lines also go to Claude Code's debug log.

## Installing

Mods load from the mods folder of a session, `~/.claude/dev-mods/<session-id>/`, once mod hot-reloading is on for that session. The folder is named after the session ID, so after a session ID changes (for example resuming in a new session), copy the mod folders into the new one.

To load a mod without the session folder, start Claude Code with `--plugin-dir <mod folder>`.

## Notes

- The engine writes `.claude-plugin/types/` and `tsconfig.json` into a loaded mod. They are generated and kept out of git.
- A function that is passed the engine handle `$` must be declared at the top level of the module file (or imported), not inside `register`; otherwise the engine refuses the change and keeps the earlier version running.
- Not tested: `/polish`, the hotkeys, and `Suggest prompt` (new).
