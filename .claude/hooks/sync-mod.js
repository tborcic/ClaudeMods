// PostToolUse hook for Edit and Write: copies a changed mod file into the live
// folder the engine loads from (~/.claude/dev-mods/<session-id>/<mod>/) and
// checks the copy byte for byte. Only these files are synced:
//   <mod>/.claude-plugin/plugin.json, <mod>/hooks/*, <mod>/types/index.d.ts
// The generated .claude-plugin/types/ folder and tsconfig.json are never touched.
// It never blocks: it prints one line for the user and exits 0.
const fs = require('fs')
const os = require('os')
const path = require('path')

function say(text) {
  process.stdout.write(JSON.stringify({ systemMessage: text }))
}

let raw = ''
process.stdin.on('data', d => (raw += d))
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw)
    const file = String(input.tool_input?.file_path ?? '')
    const root = path.resolve(input.cwd ?? process.cwd())
    const rel = path.relative(root, path.resolve(file)).split(path.sep).join('/')
    const m = /^([^/.][^/]*)\/(\.claude-plugin\/plugin\.json|hooks\/[^/]+|types\/index\.d\.ts)$/.exec(rel)
    if (m === null) return // not a mod file
    const [, mod, inside] = m
    if (!fs.existsSync(path.join(root, mod, '.claude-plugin', 'plugin.json'))) return // not a mod folder

    // Loaded straight from this repo (install.ps1 -Live): the engine watches it, nothing to copy.
    const isThisMod = p => path.resolve(p).toLowerCase() === path.join(root, mod).toLowerCase()
    if (String(process.env.CLAUDE_CODE_PLUGIN_DIRS ?? '').split(path.delimiter).filter(Boolean).some(isThisMod)) return

    const devMods = path.join(os.homedir(), '.claude', 'dev-mods')
    // The current session's folder first; else the newest folder that holds this mod.
    let live = path.join(devMods, String(input.session_id ?? ''), mod)
    if (!input.session_id || !fs.existsSync(live)) {
      const dirs = fs.existsSync(devMods) ? fs.readdirSync(devMods) : []
      const found = dirs
        .map(d => path.join(devMods, d, mod))
        .filter(p => fs.existsSync(p))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      if (found.length === 0) return say(`sync-mod: no live folder for ${mod} under dev-mods, nothing copied`)
      live = found[0]
    }

    const from = path.join(root, mod, ...inside.split('/'))
    const to = path.join(live, ...inside.split('/'))
    if (!fs.existsSync(from)) {
      // The file was deleted here: delete it from the live folder too.
      if (fs.existsSync(to)) fs.rmSync(to)
      return say(`sync-mod: removed ${mod}/${inside} from the live folder`)
    }
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
    const same = fs.readFileSync(from).equals(fs.readFileSync(to))
    say(same ? `sync-mod: ${mod}/${inside} synced and verified` : `sync-mod: ${mod}/${inside} copied but the copy DIFFERS`)
  } catch (err) {
    say(`sync-mod: failed, ${String(err)}`)
  }
})
