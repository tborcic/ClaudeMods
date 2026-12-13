# Reorder the mod lines, and open each mod's settings from its line

## Intent

Arrange the four lines above the prompt and change a mod's settings without leaving that area.

## What the user sees

```
Review on  none yet  [Findings]  Model [opus]          [▲] [▼] [Details]
Router on  no subagents yet                            [▲] [▼] [Details]
```

- `▲` / `▼` move that line one place. The order survives restarts and applies to every session.
- `Details`, at the far right of every line, opens a side panel with that mod's settings: switches for on/off, dropdowns for choices, a text box for text. A change applies at once.
- The existing `Details` button on the `change-review` line is renamed `Findings`. It does the same thing as before.
- The `Model` dropdowns stay as they are.

## Rules

- A move steps past lines that are turned off or not installed, so one click always changes what is on screen.
- `▲` on the top line and `▼` on the bottom line do nothing.
- The default order, top to bottom, is `change-review`, `prompt-polish`, `usage-glance`, `model-router`. All four mods use this same list.
- A mod the order file does not name (newly added, or an older file) goes after the named ones, in default order. A name in the file that is not installed is ignored on screen and kept in the file.
- Lines from other plugins stay above these four, in the order the engine gives them.
- A missing order file means the default order. A damaged one also shows the default order; the next press copies it to `mod-order.json.bak` before replacing it, and says so in one line.
- A line that is turned off has no buttons. Its settings are still in the app's settings, as today.
- `model-router` no longer forces its line to the bottom; that becomes its default place.

## Approaches

| | Trade-off | |
|---|---|---|
| Arrows on each line, order in one shared file | One click; the same ordering code goes into all four mods | Picked by the user |
| A `/mod-order` command in a fifth mod | Code in one place, but one more mod and an extra step | Not picked |
| A position number in each mod's settings | Clumsy, and two lines can claim the same place | Dropped |

## Left to the builder

- The shared file is `mod-order.json` in the Claude config folder, holding the mod names in order. Each mod sorts the rows from it, so any one of the four works when installed alone. A press reads the file again, changes it and writes it, then redraws the band. Only a press writes. It writes a temporary file named for the session, then renames it over `mod-order.json` (`$.fs.rename` replaces in one step), so no session reads a half-written file. There is no lock: if two sessions press at the same moment, the last one wins.
- The settings panel is built from the engine's settings rows that belong to the mod (`$.config.list` / `$.config.set`). A locked or refused change says why in one line.
- Bump each mod's version and update `README.md`.

## Not verified yet

Whether the engine lists a mod's settings rows when it is loaded from a plugin folder, as the installer does. This is checked first; if it does not, the design comes back to you.
