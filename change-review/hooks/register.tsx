import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { arrange, controls, detailsPane, loadSettings, useSettings } from './bar.tsx'

import type { Kind, Review, Usage, Verdict } from '../types'

const MOD = 'change-review'
const PANE = 'change-review'
const MAX = 60 // reviews kept
const CAP = 8000 // characters of the final file sent for review
const HUNK_CAP = 1500 // characters kept of each edit's old and new text
const MAX_HUNKS = 10 // edits per file sent for review
// Set from the settings when the module loads.
let maxFiles = 6 // files reviewed per turn
let maxRounds = 2 // times findings are sent back to Claude for one prompt of yours
const MAX_FINDINGS = 4
const TIMEOUT_MS = 45000
const MAX_TOKENS = 1500 // first try; it was 700, which cut answers off for larger files
const RETRY_TOKENS = 3000 // one retry when the first answer is cut off
const RETRY_TIMEOUT_MS = 90000
const LOG_MAX = 200000 // characters kept in the log file

// Shell commands (Bash, PowerShell): the project's files are listed before and
// after, and what changed is queued for the review. Limits keep it cheap and quiet.
const SHELL_TOOLS = ['Bash', 'PowerShell']
const SCAN_maxFiles = 6000 // a project with more source files is not scanned
const SCAN_MAX_MS = 1500 // time one listing may take; over it, shell changes are not tracked
const SCAN_MAX_DEPTH = 10
const FILE_MAX_BYTES = 300000 // bigger files are data or generated, not reviewed
let bulkLimit = 12 // a command that changes more files than this is a bulk job (formatter, checkout, install), not reviewed
const QUEUE_MAX = 40
const DIFF_CAP = 6000 // characters of a git diff sent for review
// Source files only: no data, docs, lock files or minified output.
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|ps1|psm1|cs|java|kt|go|rs|rb|php|sh|bash|bat|cmd|sql|c|cc|cpp|h|hpp|swift|vue|svelte|html|css|scss|xml|ya?ml|toml)$/i
const NOISE_NAME = /(\.min\.(js|css)|\.map|\.lock|\.d\.ts)$/i
// Build output, caches and dependencies; folders that start with a dot are skipped too.
const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', 'build', 'bin', 'obj', 'target', 'vendor', '__pycache__', 'venv', 'env', 'coverage', 'packages', 'bower_components'])
// First words of commands that only read; a command made of these alone is not scanned.
const READ_ONLY = new Set(['ls', 'dir', 'cat', 'head', 'tail', 'grep', 'rg', 'pwd', 'date', 'wc', 'type', 'cd', 'which', 'where', 'file', 'stat', 'diff', 'cmp', 'sort', 'uniq', 'tree', 'get-childitem', 'get-content', 'get-item', 'get-location', 'select-string', 'set-location', 'test-path', 'measure-object', 'resolve-path', 'get-command', 'get-date', 'echo', 'write-output', 'write-host'])
const GIT_READ_ONLY = new Set(['status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files', 'remote', 'blame', 'grep', 'describe', 'config'])

// Change a tag when the fields of what it stores change: it declines what an
// earlier version stored, which outlives a reload.
const reviews = atom({ plugin: 'change-review', key: 'reviews' } as const, [], { shape: 'reviews-2' })
// The model picked in the band's dropdown; null means the setting decides.
const chosenModel = atom({ plugin: 'change-review', key: 'chosenModel' } as const, null)
const MODELS = ['haiku', 'sonnet', 'opus']
const isReviewing = atom({ plugin: 'change-review', key: 'isReviewing' } as const, false)
// Files changed this turn that wait for the review at the end of it.
const queued = atom({ plugin: 'change-review', key: 'queued' } as const, 0)
// What the reviews of this session cost, for the pane. Kept across reloads.
const NO_USAGE: Usage = { reviews: 0, failed: 0, retries: 0, inputTokens: 0, outputTokens: 0 }
const usage = atom({ plugin: 'change-review', key: 'usage' } as const, NO_USAGE, { shape: 'usage-1' })

const SYSTEM = [
  'You are a strict reviewer of code that an AI assistant just wrote or changed.',
  'Look for real problems only: bugs, unhandled errors, missed edge cases, security holes, broken behaviour of what the change replaced, and leftovers such as debug output.',
  'For a modified file, judge the changes and whether they break what they replaced. For a new file, judge the whole file.',
  'Do not comment on style, naming or formatting. Do not invent problems; if the code is fine, say so.',
  `Report at most ${MAX_FINDINGS} findings, each one line under 120 characters that names the function or the line it concerns.`,
  'Your whole answer is one JSON object, and its first character is "{": no analysis, no explanation, no markdown fence, nothing before or after it.',
  'Shape: {"verdict":"ok"|"issues","findings":["..."]}. Use an empty findings list when the verdict is ok.',
].join(' ')

// Appended to the prompt on the retry after a cut-off answer.
const TERSE = '\n\nYour last answer was cut off. Answer again with the JSON object only, at most 3 findings, each under 100 characters.'

const two = (n: number) => String(n).padStart(2, '0')

function stamp(ms: number): string {
  if (typeof Date !== 'function') return String(ms)
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

// Time of day, fixed when the row is drawn so it never goes stale.
function clock(ms: number): string {
  if (typeof Date !== 'function') return '--:--'
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

// The log file: <config folder>/mod-logs/change-review.log, newest last. It
// holds tools, kinds, lengths and verdict counts, never a file name, code or finding.
let isLogOn = true
let logRoot: string | undefined
// First 8 characters of the session ID, so lines from different sessions can be told apart.
let logTag = '--------'
let logChain: Promise<void> = Promise.resolve()

// Declared at the top of the file: the engine only lets `$` be passed to a
// function declared here (or imported), not to one inside `register`.
async function appendLine($: any, when: string, what: string): Promise<void> {
  if (logRoot === undefined) {
    const info = await $.session.info()
    const id = /([^\\/]+)\.jsonl$/.exec(String(info.transcriptPath ?? ''))
    if (id !== null) logTag = id[1].slice(0, 8)
    // The config folder is everything before the last "projects" folder.
    const m = /^(.*)[\\/]projects[\\/]/.exec(String(info.transcriptPath ?? ''))
    if (m === null) {
      logRoot = ''
      $.ui.log(`${MOD}: no log file, the config folder is unknown`, { to: 'debug' })
      return
    }
    logRoot = `${m[1]}/mod-logs`
  }
  if (logRoot === '') return
  const path = `${logRoot}/${MOD}.log`
  const old: string = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
  let text = `${old}${when} [${logTag}] ${what}\n`
  if (text.length > LOG_MAX) {
    text = text.slice(text.length - LOG_MAX)
    const cut = text.indexOf('\n')
    text = cut >= 0 ? text.slice(cut + 1) : text
  }
  await $.fs.write(path, text)
}

// One line to the debug log and, when the option is on, to the log file.
async function note($: any, text: string): Promise<void> {
  $.ui.log(`${MOD}: ${text}`, { to: 'debug' })
  if (!isLogOn) return
  const at: number = await $.clock.now()
  const when = stamp(at)
  // Awaited: `$` may stop answering once the hook returns, so the write finishes inside it.
  logChain = logChain
    .then(() => appendLine($, when, text))
    .catch(err => {
      $.ui.log(`${MOD}: log file write failed: ${String(err)}`, { to: 'debug' })
    })
  await logChain
}

// The dropdown's pick wins over the setting.
async function pickModel($: any, fallback: string): Promise<string> {
  const chosen = await read($, chosenModel)
  return chosen !== null && MODELS.includes(chosen) ? chosen : fallback
}

// 1234 -> 1.2k
const fmt = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

const baseName = (path: string) => String(path).split(/[\\/]/).pop() || String(path)

// Long code is cut in the middle, keeping the start and the end.
function clip(text: string, cap: number): string {
  if (text.length <= cap) return text
  const half = Math.floor(cap / 2)
  return `${text.slice(0, half)}\n... [${text.length - cap} characters left out] ...\n${text.slice(text.length - half)}`
}

// One change Claude made to a file during the turn.
type Hunk = { tool: string; before: string | null; after: string }
// All the changes to one file this turn, waiting for the review.
type Change = { path: string; file: string; kind: Kind; hunks: Hunk[]; root?: string }

// One spelling for a path, so a file seen by Edit and by a shell scan is one file.
const norm = (p: string) => String(p).split('\\').join('/').toLowerCase()

// Changes made this turn; the review takes them at the turn's end. Lost on a
// reload, which drops work in flight anyway.
let queue: Change[] = []
// How many times findings went back to Claude for the current prompt of yours.
let rounds = 0
// Set when the project is too big to list; shell changes are then not tracked.
let shellOff: string | undefined

// `inn` and `out` are the tokens the model calls for this file used (both tries when it retried)
type Found = { verdict: Verdict; findings: string[]; inn?: number; out?: number; retried?: boolean }
type Spent = { inn: number; out: number; retried: boolean }

// Reads the model's JSON answer; anything else is a failed review.
function parseAnswer(text: string): Found | undefined {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    const raw = JSON.parse(text.slice(start, end + 1))
    const list: unknown[] = Array.isArray(raw.findings) ? raw.findings : []
    const findings = list
      .filter((f): f is string => typeof f === 'string' && f.trim() !== '')
      .map(f => f.replace(/\s+/g, ' ').trim().slice(0, 160))
      .slice(0, MAX_FINDINGS)
    const verdict: Verdict = findings.length > 0 || raw.verdict === 'issues' ? 'issues' : 'ok'
    return { verdict, findings }
  } catch {
    return undefined
  }
}

const failed = (why: string): Found => ({ verdict: 'failed', findings: [why] })

// An answer that was cut off: keeps the findings that arrived whole, if any.
function salvage(text: string): Found | undefined {
  const at = text.indexOf('"findings"')
  const open = at < 0 ? -1 : text.indexOf('[', at)
  if (open < 0) return undefined
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"\s*([,\]:])/g
  re.lastIndex = open
  let m = re.exec(text)
  while (m !== null && out.length < MAX_FINDINGS) {
    if (m[2] !== ':') {
      try {
        const s = JSON.parse(`"${m[1]}"`)
        if (typeof s === 'string' && s.trim() !== '') out.push(s.replace(/\s+/g, ' ').trim().slice(0, 160))
      } catch {
        // a string that does not parse is left out
      }
    }
    m = re.exec(text)
  }
  return out.length > 0 ? { verdict: 'issues', findings: out } : undefined
}

// What git says changed in a file since the last commit; empty when it cannot say.
async function gitDiff($: any, change: Change): Promise<string> {
  if (change.root === undefined) return ''
  try {
    const r = await $.process.run(['git', 'diff', 'HEAD', '--no-color', '-U3', '--', change.path], { cwd: change.root, timeoutMs: 5000 })
    return r.exitCode === 0 ? String(r.stdout).trim() : ''
  } catch (err) {
    $.ui.log(`${MOD}: git diff failed: ${String(err)}`, { to: 'debug' })
    return ''
  }
}

// True when a command only reads (ls, cat, git status...) and cannot change a file.
function isReadOnly(command: string): boolean {
  // Redirects to nowhere and fd merges (2>&1, 2>/dev/null, >$null) do not write a file.
  const text = command.replace(/\d*>&\d+/g, ' ').replace(/\d*>>?\s*(\/dev\/null|\$null|nul)\b/gi, ' ')
  if (/>/.test(text)) return false
  const segments = text.split(/&&|\|\||;|\||\r?\n/).map(s => s.trim()).filter(s => s !== '')
  if (segments.length === 0) return true
  return segments.every(seg => {
    const words = seg.split(/\s+/)
    const first = words[0].toLowerCase()
    if (first === 'git') return GIT_READ_ONLY.has((words[1] ?? '').toLowerCase())
    return READ_ONLY.has(first)
  })
}

// Source files under a folder with their size and time, for the before/after
// comparison. `complete` is false when a limit stopped the walk.
type Snap = { files: Map<string, { sig: string; path: string }>; complete: boolean }

async function scan($: any, root: string): Promise<Snap> {
  const files = new Map<string, { sig: string; path: string }>()
  const started: number = await $.clock.now()
  let complete = true
  const stack: Array<[string, number]> = [[root, 0]]
  while (stack.length > 0) {
    const [dir, depth] = stack.pop() as [string, number]
    const now: number = await $.clock.now()
    if (files.size >= SCAN_maxFiles || now - started > SCAN_MAX_MS) {
      complete = false
      break
    }
    let entries: Array<{ name: string; kind: string; size: number; mtimeMs: number }>
    try {
      entries = await $.fs.list(dir)
    } catch {
      continue // a folder that cannot be listed is left out
    }
    for (const en of entries) {
      if (en.kind === 'dir') {
        if (depth < SCAN_MAX_DEPTH && !en.name.startsWith('.') && !SKIP_DIRS.has(en.name.toLowerCase())) stack.push([`${dir}/${en.name}`, depth + 1])
      } else if (en.kind === 'file' && CODE_EXT.test(en.name) && !NOISE_NAME.test(en.name) && en.size <= FILE_MAX_BYTES) {
        files.set(norm(`${dir}/${en.name}`), { sig: `${en.size}:${en.mtimeMs}`, path: `${dir}/${en.name}` })
      }
    }
  }
  return { files, complete }
}

// Reviews one file and adds what the model calls cost to the answer.
async function reviewOne($: any, change: Change, model: string): Promise<Found> {
  const spent: Spent = { inn: 0, out: 0, retried: false }
  const found = await reviewInner($, change, model, spent)
  return { ...found, inn: spent.inn, out: spent.out, retried: spent.retried }
}

// Reviews every change of one file with a model. Never throws: a review that
// cannot be done comes back as `failed`.
async function reviewInner($: any, change: Change, model: string, spent: Spent): Promise<Found> {
  try {
    const lang = /\.([A-Za-z0-9]+)$/.exec(change.file)?.[1] ?? 'unknown'
    const parts = [
      `File type: ${lang}`,
      change.kind === 'added' ? 'Change: new file' : `Change: ${change.hunks.length} edit(s) to an existing file`,
    ]
    if (change.kind === 'modified') {
      change.hunks.slice(-MAX_HUNKS).forEach((h, i) => {
        if (h.tool === 'Edit') {
          parts.push(`Edit ${i + 1}, replaced text:\n${clip(h.before ?? '', HUNK_CAP)}\n\nnew text:\n${clip(h.after, HUNK_CAP)}`)
        } else if (h.tool === 'Write') {
          parts.push(`Write ${i + 1}, previous version:\n${clip(h.before ?? '', HUNK_CAP)}`)
        }
      })
      // A shell command left no edit record: ask git what changed, when the file is in a repository.
      if (change.hunks.some(h => SHELL_TOOLS.includes(h.tool))) {
        const diff = await gitDiff($, change)
        parts.push(diff === '' ? 'A shell command changed this file; the exact change is not known, so judge the file as it stands.' : `A shell command changed this file. Diff against the last commit:\n${clip(diff, DIFF_CAP)}`)
      }
    }
    // The file as it stands after all the changes.
    let final = ''
    try {
      final = await $.fs.read(change.path)
    } catch (err) {
      await note($, `could not read the changed file: ${String(err)}`)
      final = change.hunks[change.hunks.length - 1]?.after ?? ''
    }
    parts.push(`${change.kind === 'added' ? 'New file' : 'File after all the changes'}:\n${clip(final, CAP)}`)
    const prompt = parts.join('\n\n')
    await note($, `review start, ${change.kind}, ${change.hunks.length} change(s), ${prompt.length} chars, model ${model}`)
    let r = await $.model.complete({ model, system: SYSTEM, prompt, maxTokens: MAX_TOKENS, timeoutMs: TIMEOUT_MS, thinking: false })
    if (!r.isAnswered) {
      await note($, `review failed, ${String(r.reason)}`)
      return failed('The review could not run.')
    }
    spent.inn += r.usage.input_tokens
    spent.out += r.usage.output_tokens
    // A cut-off answer is retried once with a bigger cap and a request to be brief.
    if (r.usage.output_tokens >= MAX_TOKENS) {
      await note($, `answer hit the ${MAX_TOKENS}-token cap, retrying once with ${RETRY_TOKENS} and a request to be brief`)
      r = await $.model.complete({ model, system: SYSTEM, prompt: prompt + TERSE, maxTokens: RETRY_TOKENS, timeoutMs: RETRY_TIMEOUT_MS, thinking: false })
      spent.retried = true
      if (!r.isAnswered) {
        await note($, `retry failed, ${String(r.reason)}`)
        return failed('The review could not run.')
      }
      spent.inn += r.usage.input_tokens
      spent.out += r.usage.output_tokens
      if (r.usage.output_tokens >= RETRY_TOKENS) {
        // Still cut off: keep the findings that arrived whole, if any.
        const kept = salvage(r.text)
        if (kept === undefined) {
          await note($, `review failed, the retry hit the ${RETRY_TOKENS}-token cap with no whole finding`)
          return failed('The review was cut off.')
        }
        await note($, `retry hit the cap, kept ${kept.findings.length} whole finding(s) from the partial answer`)
        return kept
      }
    }
    const found = parseAnswer(r.text) ?? salvage(r.text)
    if (found === undefined) {
      await note($, `review failed, the answer was not JSON (${r.text.length} chars)`)
      return failed('The review answer could not be read.')
    }
    await note($, `reviewed ${change.kind}: ${found.verdict}, ${found.findings.length} findings, ${r.usage.input_tokens} input and ${r.usage.output_tokens} output tokens`)
    return found
  } catch (err) {
    await note($, `review failed: ${String(err)}`)
    return failed('The review could not run.')
  }
}

// Reviews what changed this turn, stores the results, and returns the text to
// send back to Claude (empty when there is nothing to send).
async function reviewTurn($: any, batch: Change[], model: string, canSend: boolean): Promise<string> {
  await update($, isReviewing, () => true)
  try {
    const files = batch.slice(0, maxFiles)
    if (batch.length > files.length) await note($, `reviewing ${files.length} of ${batch.length} files, the rest are over the per-turn limit`)
    const found = await Promise.all(files.map(c => reviewOne($, c, model)))
    await update($, usage, (u: Usage = NO_USAGE) => ({
      reviews: u.reviews + found.length,
      failed: u.failed + found.filter(f => f.verdict === 'failed').length,
      retries: u.retries + found.filter(f => f.retried === true).length,
      inputTokens: u.inputTokens + found.reduce((n, f) => n + (f.inn ?? 0), 0),
      outputTokens: u.outputTokens + found.reduce((n, f) => n + (f.out ?? 0), 0),
    }))
    const withIssues = files.filter((_, i) => found[i].verdict === 'issues')
    const willSend = canSend && withIssues.length > 0
    for (let i = 0; i < files.length; i++) {
      const at: number = await $.clock.now()
      const entry: Review = {
        at,
        kind: files[i].kind,
        tool: files[i].hunks[files[i].hunks.length - 1]?.tool ?? 'Edit',
        file: files[i].file,
        verdict: found[i].verdict,
        findings: found[i].findings,
        model,
        fedBack: willSend && found[i].verdict === 'issues',
      }
      await update($, reviews, (list: Review[] = []) => [...list, entry].slice(-MAX))
    }
    if (!willSend) return ''
    const lines = files
      .map((c, i) => ({ c, f: found[i] }))
      .filter(x => x.f.verdict === 'issues')
      .map(x => `${x.c.file} (${x.c.kind === 'added' ? 'new file' : 'edited'}):\n${x.f.findings.map(f => `- ${f}`).join('\n')}`)
    return [
      'An automatic review of the code you just changed found possible problems.',
      'Check each one against the code. Fix those that are real, and say briefly why you left any that are not. Make no other changes.',
      '',
      ...lines,
    ].join('\n')
  } catch (err) {
    await note($, `could not store the reviews: ${String(err)}`)
    return ''
  } finally {
    await update($, isReviewing, () => false)
  }
}

export const register: Register = (on, options) => {
  let isOn: boolean, hasEdits: boolean, hasNew: boolean, hasFeedback: boolean
  let hasShell: boolean, hasBand: boolean, hasPane: boolean, model: string
  useSettings(options, (o: any) => {
    isOn = o.enabled !== false
    hasEdits = o.reviewEdits !== false
    hasNew = o.reviewNew !== false
    hasFeedback = o.feedback !== false
    hasShell = o.reviewShell !== false
    hasBand = o.band !== false
    hasPane = o.pane !== false
    model = String(o.reviewModel ?? 'opus')
    isLogOn = o.logFile !== false
    maxFiles = Number(o.maxFiles) || 6
    maxRounds = Number(o.maxRounds) || 2
    bulkLimit = Number(o.bulkLimit) || 12
  })

  on('session.start', async ($, e, next) => {
    await loadSettings($)
    await $.command.register({
      name: 'changes',
      description: 'Open the reviews of the code Claude changed in a pane',
    })
    // A reload keeps `$.state`, but work in flight does not survive it: clear
    // the flags and the queue it would have cleared.
    queue = []
    shellOff = undefined
    await update($, isReviewing, () => false)
    await update($, queued, () => 0)
    await note($, `loaded: review=${isOn} edits=${hasEdits} new=${hasNew} shell=${hasShell} feedback=${hasFeedback} band=${hasBand} pane=${hasPane} model=${model}`)
    return next(e)
  })

  // A prompt of yours starts a fresh count of rounds; one this mod sent does not.
  on('prompt.submit', async ($, e, next) => {
    const origin: any = e.origin
    const isMine = origin?.kind === 'plugin' && origin?.name === MOD
    if (!isMine) rounds = 0
    return next(e)
  })

  on('command.run', { command: 'changes' }, async $ => {
    if (!hasPane) {
      await note($, '/changes skipped, option off')
      return { text: 'The /changes pane is turned off in settings.' }
    }
    const opened = await $.ui.open({ id: PANE, title: 'Code review' })
    if (!opened.isPlaced) {
      await note($, `pane not drawn: ${opened.reason}`)
      return { text: `The pane could not open: ${opened.reason}` }
    }
    await note($, 'pane opened')
    return { text: 'Code review pane opened.' }
  })

  // Edit changes existing code; Write adds a new file, or replaces an old one.
  // Nothing is reviewed here: the change is queued for the end of the turn.
  on('tool.call', { tool: ['Edit', 'Write'] }, async ($, e, next) => {
    if (!isOn) {
      await note($, 'skipped, option off')
      return next(e)
    }
    const path = String(e.file_path ?? '')
    const isWrite = e.tool === 'Write'
    let existed = true
    let before: string | null = null
    try {
      existed = await $.fs.exists(path)
      if (isWrite && existed) before = await $.fs.read(path)
    } catch (err) {
      await note($, `could not read the file before the change: ${String(err)}`)
    }
    const kind: Kind = isWrite && !existed ? 'added' : 'modified'
    if (kind === 'modified' && !hasEdits) {
      await note($, 'skipped, reviewing changes to existing code is off')
      return next(e)
    }
    if (kind === 'added' && !hasNew) {
      await note($, 'skipped, reviewing new code is off')
      return next(e)
    }

    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) {
      await note($, `skipped, the ${e.tool} did not run (${ran.deny !== undefined ? 'denied' : 'error result'})`)
      return ran
    }

    const after = String(isWrite ? e.content ?? '' : e.new_string ?? '')
    const old = isWrite ? before : String(e.old_string ?? '')
    if (after.trim() === '' && (old ?? '').trim() === '') {
      await note($, 'skipped, the change has no text')
      return ran
    }
    const hunk: Hunk = { tool: String(e.tool), before: old === null ? null : clip(old, HUNK_CAP), after: clip(after, HUNK_CAP) }
    const same = queue.find(c => norm(c.path) === norm(path))
    if (same === undefined) queue.push({ path, file: baseName(path), kind, hunks: [hunk] })
    else same.hunks = [...same.hunks.filter(h => !SHELL_TOOLS.includes(h.tool)), hunk]
    await update($, queued, () => queue.length)
    await note($, `queued ${kind} via ${e.tool}, ${queue.length} file(s) waiting for the end of the turn`)
    return ran
  })

  // A shell command can rewrite files without Edit or Write (python scripts,
  // sed -i, Set-Content). The project's source files are listed before and after,
  // and the ones that changed are queued like any other change. Noise limits:
  // read-only commands are not scanned; a command that changes more than bulkLimit
  // files (formatter, checkout, install, build) is logged and not reviewed; build
  // folders, dependencies, hidden folders, data and generated files are never
  // listed; a project too big to list in time is left alone for the session.
  on('tool.call', { tool: SHELL_TOOLS }, async ($, e, next) => {
    if (!isOn || !hasShell || (!hasEdits && !hasNew)) return next(e)
    if (shellOff !== undefined) return next(e)
    const command = String(e.command ?? '')
    if (e.run_in_background === true) {
      $.ui.log(`${MOD}: shell command skipped, it runs in the background`, { to: 'debug' })
      return next(e)
    }
    if (isReadOnly(command)) {
      $.ui.log(`${MOD}: shell command skipped, it only reads`, { to: 'debug' })
      return next(e)
    }
    let root = ''
    let before: Snap
    try {
      root = String(await $.session.root())
      before = await scan($, root)
    } catch (err) {
      await note($, `shell scan failed before the command: ${String(err)}`)
      return next(e)
    }
    if (!before.complete) {
      shellOff = `the project has more than ${SCAN_maxFiles} source files or the listing took over ${SCAN_MAX_MS} ms`
      await note($, `shell changes are not tracked for this session, ${shellOff}`)
      return next(e)
    }

    const ran = await next(e)
    if (ran.deny !== undefined) return ran // denied: nothing ran

    try {
      const after = await scan($, root)
      if (!after.complete) {
        await note($, 'shell scan after the command was incomplete, nothing queued')
        return ran
      }
      const changed: Array<{ path: string; kind: Kind }> = []
      for (const [key, now] of after.files) {
        const was = before.files.get(key)
        if (was === undefined) changed.push({ path: now.path, kind: 'added' })
        else if (was.sig !== now.sig) changed.push({ path: now.path, kind: 'modified' })
      }
      if (changed.length === 0) {
        $.ui.log(`${MOD}: shell command changed no source file`, { to: 'debug' })
        return ran
      }
      if (changed.length > bulkLimit) {
        await note($, `bulk change, a ${e.tool} command changed ${changed.length} files (limit ${bulkLimit}), not reviewed`)
        $.ui.toast(`Review skipped: a command changed ${changed.length} files`)
        return ran
      }
      let added = 0
      for (const c of changed) {
        if ((c.kind === 'modified' && !hasEdits) || (c.kind === 'added' && !hasNew)) continue
        if (queue.some(q => norm(q.path) === norm(c.path))) continue // Edit or Write already covers it
        if (queue.length >= QUEUE_MAX) {
          await note($, `queue full (${QUEUE_MAX}), more changed files are not reviewed`)
          break
        }
        queue.push({ path: c.path, file: baseName(c.path), kind: c.kind, root, hunks: [{ tool: String(e.tool), before: null, after: '' }] })
        added += 1
      }
      await update($, queued, () => queue.length)
      await note($, `queued ${added} of ${changed.length} file(s) changed by a ${e.tool} command, ${queue.length} waiting for the end of the turn`)
    } catch (err) {
      await note($, `shell scan failed after the command: ${String(err)}`)
    }
    return ran
  })

  // The review runs once the turn is over, over everything changed in it. The
  // findings then go back to Claude as a prompt, up to maxRounds times.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined) return done // a subagent's turn: leave the queue for the main one
    if (queue.length === 0) return done
    const batch = queue
    queue = []
    await update($, queued, () => 0)
    if (!isOn) {
      await note($, `dropped ${batch.length} queued file(s), option off`)
      return done
    }
    if (e.reason !== 'answer') {
      await note($, `dropped ${batch.length} queued file(s), the turn ended as ${e.reason}`)
      return done
    }
    const canSend = hasFeedback && rounds < maxRounds
    if (hasFeedback && !canSend) await note($, `findings will not be sent back, ${maxRounds} rounds already used for this prompt`)
    const text = await reviewTurn($, batch, await pickModel($, model), canSend)
    if (text !== '') {
      rounds += 1
      await note($, `sending the findings back to Claude, round ${rounds} of ${maxRounds}, ${text.length} chars`)
      // Not awaited: the prompt waits for the session to go idle, which is after this hook returns.
      $.prompt.submit({ text }).catch((err: unknown) => {
        $.ui.log(`${MOD}: could not send the findings back: ${String(err)}`, { to: 'debug' })
      })
    }
    return done
  })

  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) => arrange($, e, next))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!hasBand) {
      $.ui.log('change-review: review line hidden, option off', { to: 'debug' })
      return next(e)
    }
    const list = await read($, reviews)
    const busy = await read($, isReviewing)
    const waiting = await read($, queued)
    const current = await pickModel($, model)
    const { Box, Text, Button, Select } = $.ui.resolve(e)
    const nOk = list.filter(r => r.verdict === 'ok').length
    const nIssues = list.filter(r => r.verdict === 'issues').length
    const nFailed = list.filter(r => r.verdict === 'failed').length
    const last = list[list.length - 1]

    return (
      <Box gap={2} flexWrap="wrap">
        <Box>
          <Text dimColor wrap="truncate">Review </Text>
          <Text color={isOn ? 'success' : 'warning'} wrap="truncate">{isOn ? 'on' : 'off'}</Text>
        </Box>
        {busy ? <Text color="warning" wrap="truncate">reviewing…</Text> : null}
        {waiting > 0 && !busy ? <Text color="warning" wrap="truncate">{`${waiting} queued`}</Text> : null}
        {list.length === 0 ? (
          <Text dimColor wrap="truncate">none yet</Text>
        ) : (
          <Box gap={1}>
            <Text wrap="truncate">{`${list.length}`}</Text>
            <Text color="success" wrap="truncate">{`✓${nOk}`}</Text>
            {nIssues > 0 ? <Text color="warning" wrap="truncate">{`⚠${nIssues}`}</Text> : <Text dimColor wrap="truncate">{`⚠${nIssues}`}</Text>}
            {nFailed > 0 ? <Text color="error" wrap="truncate">{`✗${nFailed}`}</Text> : null}
            {last === undefined ? null : (
              <Text dimColor wrap="truncate">
                {last.verdict === 'ok' ? 'last clean' : last.verdict === 'issues' ? (last.fedBack ? 'last sent to Claude' : 'last has issues') : 'last failed'}
              </Text>
            )}
          </Box>
        )}
        <Box flexShrink={0}>
          <Select
            key="model"
            label="Model"
            options={MODELS.map(m => ({ value: m, label: m }))}
            value={current}
            onSelect={async (value: string) => {
              if (!MODELS.includes(value)) return
              await update($, chosenModel, () => value)
              await note($, `review model set to ${value} from the band`)
            }}
          />
        </Box>
        {controls($, $.ui.resolve(e))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, reviews)
    const busy = await read($, isReviewing)
    const waiting = await read($, queued)
    const total = list.length
    const nOk = list.filter(r => r.verdict === 'ok').length
    const nIssues = list.filter(r => r.verdict === 'issues').length
    const nFailed = list.filter(r => r.verdict === 'failed').length
    const nAdded = list.filter(r => r.kind === 'added').length
    const nModified = total - nAdded
    const current = await pickModel($, model)
    const spend = await read($, usage)
    const room = Math.max(3, Math.floor(((e.viewport?.rows ?? 24) - 12) / 3))
    const recent = list.slice(-room).reverse()

    const stat = (n: number, label: string) => (
      <Box flexDirection="column" borderStyle="round" paddingX={1} flexGrow={1}>
        <Text bold size="heading">{n}</Text>
        <Text dimColor>{label}</Text>
      </Box>
    )
    const mark = (v: Verdict) => (v === 'ok' ? '✓' : v === 'issues' ? '⚠' : '✗')
    const color = (v: Verdict) => (v === 'ok' ? 'success' : v === 'issues' ? 'warning' : 'error')

    const body = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Box gap={1}>
            <Text bold size="heading">Code review</Text>
            <Text color={isOn ? 'success' : 'warning'}>{isOn ? '● On' : '○ Off'}</Text>
            {busy ? <Text color="warning">reviewing…</Text> : null}
            {waiting > 0 && !busy ? <Text color="warning">{`${waiting} file(s) queued`}</Text> : null}
          </Box>
          <Text dimColor>
            When Claude finishes a turn, a model reviews every file it edited or created in it (with Edit, Write, or a Bash or PowerShell command), once per file.
            {hasFeedback ? ` Findings go back to Claude as a prompt, up to ${maxRounds} times for each prompt of yours.` : ' Findings are shown here only.'}
          </Text>
          <Text dimColor>
            Edits {hasEdits ? 'on' : 'off'} · New files {hasNew ? 'on' : 'off'} · Shell commands {hasShell ? 'on' : 'off'} · Send back {hasFeedback ? 'on' : 'off'} · Model {current}
          </Text>
        </Box>

        <Text dimColor>
          {spend.reviews === 0
            ? 'Usage this session: no reviews yet'
            : `Usage this session: ${spend.reviews} review(s) · ${fmt(spend.inputTokens)} tokens in · ${fmt(spend.outputTokens)} out${spend.retries > 0 ? ` · ${spend.retries} retried` : ''}${spend.failed > 0 ? ` · ${spend.failed} failed` : ''}`}
        </Text>

        {total === 0 ? (
          <Box flexDirection="column" borderStyle="round" paddingX={1}>
            <Text bold>No changes reviewed yet</Text>
            <Text dimColor>
              When Claude edits an existing file or creates a new one, the review appears here once its turn ends.
            </Text>
          </Box>
        ) : (
          <Box flexDirection="column" gap={1}>
            <Box gap={1}>
              {stat(total, 'reviewed')}
              {stat(nModified, 'edited files')}
              {stat(nAdded, 'new files')}
              {stat(nIssues, 'with issues')}
            </Box>
            <Text dimColor>{`${nOk} clean${nFailed > 0 ? ` · ${nFailed} could not be reviewed` : ''}`}</Text>

            <Box flexDirection="column">
              <Box justifyContent="space-between">
                <Text bold>Latest reviews</Text>
                <Button key="clear" label="Clear" hotkey="c" onPress={() => update($, reviews, () => [])} />
              </Box>
              {recent.map(r => (
                <Box flexDirection="column">
                  <Box gap={1}>
                    <Box width={6}><Text dimColor>{clock(r.at)}</Text></Box>
                    <Box width={2}><Text color={color(r.verdict)}>{mark(r.verdict)}</Text></Box>
                    <Box width={9}><Text bold>{r.kind}</Text></Box>
                    <Box flexGrow={1}><Text wrap="truncate">{r.file}</Text></Box>
                    <Text dimColor>{`${r.fedBack ? 'sent to Claude · ' : ''}${r.model}`}</Text>
                  </Box>
                  {r.findings.map(f => (
                    <Box gap={1}>
                      <Box width={6}><Text dimColor> </Text></Box>
                      <Text>{`- ${f}`}</Text>
                    </Box>
                  ))}
                </Box>
              ))}
            </Box>

            <Text dimColor>
              ✓ clean · ⚠ issues found · ✗ the review could not run. A review is a model's opinion: read the change before relying on it.
            </Text>
          </Box>
        )}
      </Box>
    )
    return detailsPane($, ui, body)
  })
}
