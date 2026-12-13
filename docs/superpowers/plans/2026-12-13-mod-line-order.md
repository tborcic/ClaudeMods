# Mod Line Order and Settings Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Arrows that reorder the four mod lines, and a `Details` button on each that opens that mod's settings.

**Architecture:** Each mod carries two identical files: `hooks/order.mjs` (pure ordering) and `hooks/bar.tsx` (controls, row sorting, settings pane). Plugins are installed one folder each, so the files are copied, and a test keeps the copies identical.

**Spec:** `docs/superpowers/specs/2026-12-13-mod-line-order-design.md`

## Global Constraints

- Default order: `change-review`, `prompt-polish`, `usage-glance`, `model-router`.
- File `mod-order.json` in the config folder; written only by a press, as `mod-order.<session>.tmp` then `$.fs.rename`.
- `$` only goes to top-level or imported functions. No silent `catch`.
- No commits unless the user asks.

## Review Focus

- Damaged order file: default order shown; backup before replace (test: `parseOrder` covers spotting the damage; the backup itself is a live check).
- A neighbour line turned off or not installed: one press still moves what is seen (test: `moved`).
- Another plugin's row above the prompt: stays above the four (test: `sortRows`).
- Engine lists no rows for this mod: arrows still work, panel says so (bar.tsx; live check).
- A refused or locked setting: one-line reason (bar.tsx; live check).

---

### Task 1: Ordering logic

**Files:** Create `change-review/hooks/order.mjs`; test `tests/order.test.mjs`.

**Produces:** `DEFAULT: string[]`, `parseOrder(text): string[] | null`, `fullOrder(saved): string[]`, `moved(order, name, dir: -1 | 1, visible: string[]): string[]`, `sortRows(rows: {plugin: string}[], order): rows`.

- [ ] Write tests: damaged text gives `null`; unknown names are kept; missing mods follow in default order; `moved` skips hidden lines and does nothing at either end; other plugins' rows stay first; the four copies of both files are identical.
- [ ] Run `node --test tests/order.test.mjs` and see it fail.
- [ ] Implement `order.mjs`; run until the logic tests pass.

### Task 2: Controls, sorting and settings pane

**Files:** Create `<mod>/hooks/bar.tsx` (four copies); modify four `register.tsx`.

**Consumes:** Task 1.

**Produces:** `controls($, ui)` (▲ ▼ Details), `arrange($, e, next)` (`AbovePromptList`), `settingsPane($, ui)` (pane `<mod>-settings`).

- [ ] Write `bar.tsx`; add controls at the far right of each line, the list hook and the pane hook.
- [ ] In `bar.tsx`, `move($, dir)` saves a press: back up a damaged file to `mod-order.json.bak`, write the temp file, `$.fs.rename` it over `mod-order.json`. It needs the engine, so it has no node test; check it live.
- [ ] Remove `model-router`'s put-last hook; rename `change-review`'s `Details` to `Findings`.
- [ ] Copy both files to the other mods; `node --test tests/order.test.mjs` passes.

### Task 3: Versions, README, verify

- [ ] Minor version bump in each `plugin.json`; describe arrows, `Details` and `Findings` in `README.md` and the layout in `CLAUDE.md`.
- [ ] `node --test tests/order.test.mjs`; check every module parses; live check after the installed copies are updated.
