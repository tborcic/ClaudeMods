// PostToolUse hook for Edit and Write on hooks/register.tsx: warns when a
// helper declared INSIDE `register` takes `$`. The engine only lets `$` be
// passed to a function declared at the top level of the module (or imported)
// and refuses the whole file otherwise. This is a line-based heuristic and
// warn-only: it tells Claude, it never blocks.
const fs = require('fs')

function warn(text) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } }))
}

let raw = ''
process.stdin.on('data', d => (raw += d))
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw)
    const file = String(input.tool_input?.file_path ?? '').split('\\').join('/')
    if (!/\/hooks\/register\.tsx?$/.test(file) || !fs.existsSync(file)) return
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    const start = lines.findIndex(l => /^export const register\b/.test(l))
    if (start < 0) return
    const hits = []
    for (let i = start + 1; i < lines.length; i++) {
      const l = lines[i]
      // `function name($...)` or `const name = async ($...) =>` declared inside register (indented).
      const fn = /^\s+(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/.exec(l)
      const arrow = /^\s+const\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]+)?=>/.exec(l)
      const m = fn ?? arrow
      if (m !== null && /(^|[\s,(])\$\s*[:,)]|(^|[\s,(])\$\s*$/.test(m[2])) hits.push(`line ${i + 1}: ${m[1]}`)
    }
    if (hits.length === 0) return
    warn(
      `check-dollar: ${file.split('/').slice(-3).join('/')} declares a helper that takes $ inside register (${hits.join('; ')}). ` +
        'The engine refuses the whole file for this. Move the helper above `register` at the top level and pass what it needs as arguments.',
    )
  } catch (err) {
    process.stderr.write(`check-dollar: failed, ${String(err)}\n`)
  }
})
