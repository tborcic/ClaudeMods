// The controls at the end of each mod line: move up, move down, and Details, a
// pane about the mod. The same file is in every mod, because a mod is installed as one folder.
// Every function here is top level, so the engine allows passing `$` to it.

import { DEFAULT, fullOrder, moved, parseOrder, rowsFor, sortRows } from './order.mjs'

// The mods whose lines are on screen, as the band last drew them.
let onScreen: string[] = []

function say($: any, text: string): void {
  $.ui.log(`${$.plugin.name}: ${text}`, { to: 'debug' })
}

// The Claude config folder (everything before the last "projects" folder of the
// transcript path) and the transcript path itself.
async function configFolder($: any) {
  const info = await $.session.info()
  const transcript = String(info.transcriptPath ?? '')
  return { folder: /^(.*)[\\/]projects[\\/]/.exec(transcript)?.[1], transcript }
}

// The saved order, or undefined when the config folder is unknown.
async function readOrder($: any) {
  const { folder, transcript } = await configFolder($)
  if (folder === undefined) return undefined
  const path = `${folder}/mod-order.json`
  const tag = /([^\\/]+)\.jsonl$/.exec(transcript)?.[1].slice(0, 8) ?? 'session'
  const temp = `${folder}/mod-order.${tag}.tmp`
  if (!(await $.fs.exists(path))) return { path, temp, saved: [], damaged: undefined }
  const text = String(await $.fs.read(path))
  const names = parseOrder(text)
  return { path, temp, saved: names ?? [], damaged: names === null ? text : undefined }
}

// The `AbovePromptList` hook. Every mod runs it; sorting twice changes nothing.
export async function arrange($: any, e: any, next: any) {
  onScreen = e.props.rows.map((r: any) => r.plugin)
  let order = fullOrder([])
  try {
    const file = await readOrder($)
    if (file !== undefined) order = fullOrder(file.saved)
  } catch (err) {
    say($, `line order not read: ${String(err)}`)
  }
  return next({ ...e, props: { ...e.props, rows: sortRows(e.props.rows, order) } })
}

// Moves this mod's line one place. Only this writes the order file.
async function move($: any, dir: number): Promise<void> {
  try {
    const file = await readOrder($)
    if (file === undefined) {
      say($, 'line order not saved, the config folder is unknown')
      $.ui.toast('Could not save the line order')
      return
    }
    const me = $.plugin.name
    const before = fullOrder(file.saved)
    // A list that lacks this mod is not to be trusted: move among all four.
    const after = moved(before, me, dir, onScreen.includes(me) ? onScreen : DEFAULT)
    if (after.join() === before.join()) return
    if (file.damaged !== undefined) {
      await $.fs.write(`${file.path}.bak`, file.damaged)
      $.ui.toast('The saved line order was unreadable; a copy is in mod-order.json.bak')
    }
    await $.fs.write(file.temp, `${JSON.stringify(after)}\n`)
    await $.fs.rename(file.temp, file.path)
    $.ui.invalidate('ui.render')
  } catch (err) {
    say($, `line order not saved: ${String(err)}`)
    $.ui.toast('Could not save the line order')
  }
}

async function openDetails($: any): Promise<void> {
  const name = $.plugin.name
  try {
    // The pane each mod draws has the mod's name as its id.
    const opened = await $.ui.open({ id: name, title: name })
    if (!opened.isPlaced) {
      say($, `details pane not drawn: ${opened.reason}`)
      $.ui.toast(`Details could not open: ${opened.reason}`)
    }
  } catch (err) {
    say($, `details pane not opened: ${String(err)}`)
    $.ui.toast('Details could not open')
  }
}

// The three buttons at the far right of a line. The box takes the free space, and
// moves to a line of its own when the row has no room, instead of covering it.
export function controls($: any, ui: any) {
  const { Box, Button } = ui
  return (
    <Box gap={1} flexGrow={1} flexShrink={0} justifyContent="flex-end">
      <Button key="move-up" label="▲" onPress={() => move($, -1)} />
      <Button key="move-down" label="▼" onPress={() => move($, 1)} />
      <Button key="details" label="Details" onPress={() => openDetails($)} />
    </Box>
  )
}

// Settings. The desktop app lists no settings rows for a mod, so each mod keeps
// what you change in its own store and lays it over the options it loaded with.
let loaded: Record<string, any> = {}
let apply: (options: any) => void = () => {}

// Called from `register`: `onChange` sets the mod's variables from the options.
export function useSettings(options: any, onChange: (options: any) => void): void {
  loaded = { ...options }
  apply = onChange
  apply(loaded)
}

async function saved($: any): Promise<Record<string, any>> {
  const value = await $.store.get('settings')
  return value !== null && typeof value === 'object' ? value : {}
}

// Called at `session.start`, and after each change.
export async function loadSettings($: any): Promise<void> {
  try {
    apply({ ...loaded, ...(await saved($)) })
    $.ui.invalidate('ui.render')
  } catch (err) {
    say($, `saved settings not read: ${String(err)}`)
  }
}

async function change($: any, key: string, value: unknown): Promise<void> {
  try {
    await $.store.set('settings', { ...(await saved($)), [key]: value })
    await loadSettings($)
  } catch (err) {
    say($, `${key} not changed: ${String(err)}`)
    $.ui.toast('Could not change the setting')
  }
}

async function resetSettings($: any): Promise<void> {
  try {
    await $.store.delete('settings')
    await loadSettings($)
  } catch (err) {
    say($, `settings not reset: ${String(err)}`)
    $.ui.toast('Could not reset the settings')
  }
}

const LOG_LINES = 12 // latest log lines shown in the pane

// Name, version and description from the mod's own manifest.
async function manifest($: any) {
  try {
    return JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)))
  } catch (err) {
    say($, `manifest not read: ${String(err)}`)
    return {}
  }
}

// The latest lines of the mod's log, newest first, without the session tag.
async function activity($: any): Promise<string[]> {
  try {
    const { folder } = await configFolder($)
    if (folder === undefined) return []
    const path = `${folder}/mod-logs/${$.plugin.name}.log`
    if (!(await $.fs.exists(path))) return []
    const lines = String(await $.fs.read(path)).split('\n').filter(Boolean)
    return lines.slice(-LOG_LINES).reverse().map(l => l.replace(/ \[[^\]]*\]/, ''))
  } catch (err) {
    say($, `log not read: ${String(err)}`)
    return []
  }
}

function settingControl($: any, ui: any, r: any) {
  const { Box, Text, Button, Select, Input } = ui
  if (r.kind === 'boolean') {
    return (
      <Box gap={1}>
        <Button key={`set-${r.key}`} label={r.value ? 'On' : 'Off'} onPress={() => change($, r.key, !r.value)} />
        <Text>{r.label}</Text>
      </Box>
    )
  }
  if (r.kind === 'choice') {
    return (
      <Select
        key={`set-${r.key}`}
        label={r.label}
        options={(r.options ?? []).map((o: string) => ({ value: o, label: o }))}
        value={String(r.value)}
        onSelect={(value: string) => change($, r.key, value)}
      />
    )
  }
  return (
    <Input
      key={`set-${r.key}`}
      label={r.label}
      value={String(r.value)}
      submitLabel="save"
      onSubmit={(value: string) => {
        if (r.kind !== 'number') return change($, r.key, value)
        const n = Number(value)
        // Number('') is 0, so an empty field is refused by hand.
        if (value.trim() !== '' && Number.isFinite(n)) return change($, r.key, n)
        $.ui.toast('Not changed: that is not a number')
      }}
    />
  )
}

// This mod's settings with the values in use, or undefined when they cannot be read.
async function settingRows($: any, fields: any) {
  try {
    const own = await saved($)
    return { rows: rowsFor(fields, { ...loaded, ...own }), isChanged: Object.keys(own).length > 0 }
  } catch (err) {
    say($, `settings not read: ${String(err)}`)
    return undefined
  }
}

// The Details pane: what the mod is, what it shows (`body`, drawn by the mod),
// its recent activity and its settings.
export async function detailsPane($: any, ui: any, body: any) {
  const { Box, Text, Button } = ui
  const name = $.plugin.name
  const about = await manifest($)
  const settings = await settingRows($, about.userConfig)
  const lines = await activity($)

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text bold size="heading">{`${name}${about.version === undefined ? '' : ` ${about.version}`}`}</Text>
        {about.description === undefined ? null : <Text dimColor>{about.description}</Text>}
      </Box>
      {body}
      <Box flexDirection="column">
        <Text bold>Recent activity</Text>
        {lines.length === 0 ? <Text dimColor>Nothing logged yet (or the log file is off).</Text> : null}
        {lines.map(l => <Text dimColor wrap="truncate">{l}</Text>)}
      </Box>
      <Box flexDirection="column" gap={1}>
        <Text bold>Settings</Text>
        {settings === undefined ? <Text color="error">The settings could not be read.</Text> : null}
        {settings?.rows.length === 0 ? <Text dimColor>No settings are listed for this mod.</Text> : null}
        {(settings?.rows ?? []).map((r: any) => (
          <Box flexDirection="column">
            {settingControl($, ui, r)}
            {r.description === undefined ? null : <Text dimColor>{r.description}</Text>}
          </Box>
        ))}
        {settings?.isChanged ? <Button key="reset-settings" label="Reset to defaults" onPress={() => resetSettings($)} /> : null}
        <Text dimColor>Saved by the mod. Other open sessions pick a change up when they next reload it.</Text>
      </Box>
    </Box>
  )
}
