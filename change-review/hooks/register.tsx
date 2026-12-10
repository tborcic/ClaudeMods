import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Kind, Review, Verdict } from '../types'

const MOD = 'change-review'
const PANE = 'change-review'
const MAX = 60 // reviews kept
const CAP = 8000 // characters of code sent for review, per piece
const MAX_FINDINGS = 4
const TIMEOUT_MS = 30000
const MAX_TOKENS = 700
const LOG_MAX = 200000 // characters kept in the log file

// Change a tag when the fields of what it stores change: it declines what an
// earlier version stored, which outlives a reload.
const reviews = atom({ plugin: 'change-review', key: 'reviews' } as const, [], { shape: 'reviews-1' })
// The model picked in the band's dropdown; null means the setting decides.
const chosenModel = atom({ plugin: 'change-review', key: 'chosenModel' } as const, null)
const MODELS = ['haiku', 'sonnet', 'opus']
const isReviewing = atom({ plugin: 'change-review', key: 'isReviewing' } as const, false)

const SYSTEM = [
  'You are a strict reviewer of code that an AI assistant just wrote or changed.',
  'Look for real problems only: bugs, unhandled errors, missed edge cases, security holes, broken behaviour of what the change replaced, and leftovers such as debug output.',
  'For a modified file, judge the changed part and whether it breaks what it replaced. For a new file, judge the whole file.',
  'Do not comment on style, naming or formatting. Do not invent problems; if the code is fine, say so.',
  `Report at most ${MAX_FINDINGS} findings, each one line under 120 characters that names the function or the line it concerns.`,
  'Answer with JSON only, no prose: {"verdict":"ok"|"issues","findings":["..."]}. Use an empty findings list when the verdict is ok.',
].join(' ')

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

const baseName = (path: string) => String(path).split(/[\\/]/).pop() || String(path)

// Long code is cut in the middle, keeping the start and the end.
function clip(text: string): string {
  if (text.length <= CAP) return text
  const half = Math.floor(CAP / 2)
  return `${text.slice(0, half)}\n... [${text.length - CAP} characters left out] ...\n${text.slice(text.length - half)}`
}

type Found = { verdict: Verdict; findings: string[] }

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

async function record($: any, entry: Omit<Review, 'at'>): Promise<void> {
  try {
    const at: number = await $.clock.now()
    await update($, reviews, (list: Review[] = []) => [...list, { ...entry, at }].slice(-MAX))
  } catch (err) {
    await note($, `could not record the review: ${String(err)}`)
  }
}

// Reviews one change with a model and stores the result. Never throws: a
// review that cannot be done is stored as `failed`, and the edit goes on.
async function reviewChange(
  $: any,
  input: { tool: string; kind: Kind; file: string; before: string | null; after: string },
  model: string,
): Promise<void> {
  await update($, isReviewing, () => true)
  try {
    const lang = /\.([A-Za-z0-9]+)$/.exec(input.file)?.[1] ?? 'unknown'
    const parts = [`File type: ${lang}`, `Change: ${input.kind === 'added' ? 'new file' : 'edit to an existing file'}`]
    if (input.kind === 'added') {
      parts.push(`New file:\n${clip(input.after)}`)
    } else if (input.tool === 'Edit') {
      parts.push(`Replaced text:\n${clip(input.before ?? '')}`, `New text:\n${clip(input.after)}`)
    } else {
      parts.push(`Previous version:\n${clip(input.before ?? '')}`, `New version:\n${clip(input.after)}`)
    }
    const prompt = parts.join('\n\n')
    await note($, `review start, ${input.tool} ${input.kind}, ${prompt.length} chars, model ${model}`)
    const r = await $.model.complete({ model, system: SYSTEM, prompt, maxTokens: MAX_TOKENS, timeoutMs: TIMEOUT_MS, thinking: false })
    if (!r.isAnswered) {
      await note($, `review failed, ${String(r.reason)}`)
      await record($, { kind: input.kind, tool: input.tool, file: input.file, verdict: 'failed', findings: ['The review could not run.'], model })
      return
    }
    if (r.usage.output_tokens >= MAX_TOKENS) {
      await note($, `review failed, the answer hit the ${MAX_TOKENS}-token cap`)
      await record($, { kind: input.kind, tool: input.tool, file: input.file, verdict: 'failed', findings: ['The review was cut off.'], model })
      return
    }
    const found = parseAnswer(r.text)
    if (found === undefined) {
      await note($, `review failed, the answer was not JSON (${r.text.length} chars)`)
      await record($, { kind: input.kind, tool: input.tool, file: input.file, verdict: 'failed', findings: ['The review answer could not be read.'], model })
      return
    }
    await record($, { kind: input.kind, tool: input.tool, file: input.file, verdict: found.verdict, findings: found.findings, model })
    await note($, `reviewed ${input.kind} via ${input.tool}: ${found.verdict}, ${found.findings.length} findings, ${r.usage.output_tokens} output tokens`)
  } catch (err) {
    await note($, `review failed: ${String(err)}`)
    await record($, { kind: input.kind, tool: input.tool, file: input.file, verdict: 'failed', findings: ['The review could not run.'], model })
  } finally {
    await update($, isReviewing, () => false)
  }
}

export const register: Register = (on, options) => {
  const isOn = options.enabled !== false
  const hasEdits = options.reviewEdits !== false
  const hasNew = options.reviewNew !== false
  const hasBand = options.band !== false
  const hasPane = options.pane !== false
  const model = String(options.reviewModel ?? 'opus')
  isLogOn = options.logFile !== false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'changes',
      description: 'Open the reviews of the code Claude changed in a pane',
    })
    // A reload keeps `$.state`, but a review in flight does not survive it:
    // clear the flag it would have cleared.
    await update($, isReviewing, () => false)
    await note($, `loaded: review=${isOn} edits=${hasEdits} new=${hasNew} band=${hasBand} pane=${hasPane} model=${model}`)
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
    await reviewChange($, { tool: String(e.tool), kind, file: baseName(path), before: old, after }, await pickModel($, model))
    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!hasBand) {
      $.ui.log('change-review: review line hidden, option off', { to: 'debug' })
      return next(e)
    }
    const list = await read($, reviews)
    const busy = await read($, isReviewing)
    const current = await pickModel($, model)
    const { Box, Text, Button, Select } = $.ui.resolve(e)
    const nOk = list.filter(r => r.verdict === 'ok').length
    const nIssues = list.filter(r => r.verdict === 'issues').length
    const nFailed = list.filter(r => r.verdict === 'failed').length
    const last = list[list.length - 1]

    return (
      <Box gap={2}>
        <Box>
          <Text dimColor>Code review </Text>
          <Text color={isOn ? 'success' : 'warning'}>{isOn ? 'on' : 'off'}</Text>
        </Box>
        {busy ? <Text color="warning">reviewing…</Text> : null}
        {list.length === 0 ? (
          <Text dimColor>no changes reviewed yet</Text>
        ) : (
          <Box gap={2}>
            <Text>{`${list.length} reviewed`}</Text>
            <Text color="success">{`✓ ${nOk}`}</Text>
            {nIssues > 0 ? <Text color="warning">{`⚠ ${nIssues}`}</Text> : <Text dimColor>{`⚠ ${nIssues}`}</Text>}
            {nFailed > 0 ? <Text color="error">{`✗ ${nFailed} failed`}</Text> : null}
            {last === undefined ? null : (
              <Text dimColor wrap="truncate">
                {`last: ${last.kind} ${last.file} ${last.verdict === 'ok' ? '✓' : last.verdict === 'issues' ? `⚠ ${last.findings[0] ?? ''}` : '✗'}`}
              </Text>
            )}
          </Box>
        )}
        {hasPane ? (
          <Button
            key="details"
            label="Details"
            hotkey="v"
            onPress={async () => {
              const opened = await $.ui.open({ id: PANE, title: 'Code review' })
              if (!opened.isPlaced) await note($, `pane not drawn: ${opened.reason}`)
            }}
          />
        ) : null}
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
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, reviews)
    const busy = await read($, isReviewing)
    const total = list.length
    const nOk = list.filter(r => r.verdict === 'ok').length
    const nIssues = list.filter(r => r.verdict === 'issues').length
    const nFailed = list.filter(r => r.verdict === 'failed').length
    const nAdded = list.filter(r => r.kind === 'added').length
    const nModified = total - nAdded
    const current = await pickModel($, model)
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

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Box gap={1}>
            <Text bold size="heading">Code review</Text>
            <Text color={isOn ? 'success' : 'warning'}>{isOn ? '● On' : '○ Off'}</Text>
            {busy ? <Text color="warning">reviewing…</Text> : null}
          </Box>
          <Text dimColor>
            After Claude edits or creates a file, a model reviews the change for bugs and risks. Reviews are for this session.
          </Text>
          <Text dimColor>
            Edits {hasEdits ? 'on' : 'off'} · New files {hasNew ? 'on' : 'off'} · Model {current}
          </Text>
        </Box>

        {total === 0 ? (
          <Box flexDirection="column" borderStyle="round" paddingX={1}>
            <Text bold>No changes reviewed yet</Text>
            <Text dimColor>
              When Claude edits an existing file or creates a new one, the review appears here with what it found.
            </Text>
          </Box>
        ) : (
          <Box flexDirection="column" gap={1}>
            <Box gap={1}>
              {stat(total, 'reviewed')}
              {stat(nModified, 'edits')}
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
                    <Text dimColor>{`${r.tool} · ${r.model}`}</Text>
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
  })
}
