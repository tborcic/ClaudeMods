import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { arrange, controls, detailsPane, loadSettings, useSettings } from './bar.tsx'

import type { Decision, Outcome } from '../types'

type Tier = 'haiku' | 'sonnet' | 'opus'

const MOD = 'model-router'
const PANE = 'model-router'
const MAX = 300 // decisions kept for the dashboard
const RESEND_MS = 120000 // how long a rewritten call waits to be sent again
const PENDING_MAX = 20
const LOG_MAX = 200000 // characters kept in the log file

// Change a tag when the fields of what it stores change: it declines what an
// earlier version stored, which outlives a reload.
const decisions = atom({ plugin: 'model-router', key: 'decisions' } as const, [], { shape: 'decisions-1' })
// Calls the router rewrote that have not run yet. Under auto mode the first
// rewritten call is blocked and the same call is sent again with its model set.
const pending = atom({ plugin: 'model-router', key: 'pending' } as const, [], { shape: 'pending-1' })

const RULE = [
  'When you delegate with the Agent tool, set its `model`:',
  '- haiku: lookups, searches, listing, reading many files.',
  '- sonnet: well-specified edits, tests, docs, renames.',
  '- opus: design, hard debugging, review.',
  'An agent type that already fixes a model needs none.',
].join('\n')

const LABELS = ['haiku: lookup, search or listing', 'sonnet: well-specified edit, test or docs', 'opus: design, hard debugging or review'] as const

// Words that decide opus on their own, then words that decide it only when the
// task does not open with a lookup verb ("Find where the review settings are").
const STRONG = /\b(architect\w*|root[- ]cause|audit|trade-?offs?)\b/i
const WEAK = /\b(design|review|debug\w*)\b/i
const LEAD = /^\s*(find|where|list|search|grep|look ?up|which|what does|read)\b/i
const LOOKUP = /\b(find|where|list|search|grep|look ?up|which|what does|read)\b/i
const CHANGE = /\b(edit|write|implement|fix|change|refactor|create|add|delete|remove|rename|update)\b/i

function byRule(description: string, prompt: string): { tier: Tier; why: string } | undefined {
  const head = `${description}\n${prompt.slice(0, 300)}`
  const isShortRead = prompt.length < 400 && !CHANGE.test(head)
  if (STRONG.test(head)) return { tier: 'opus', why: 'design/review keyword' }
  if (isShortRead && LEAD.test(description)) return { tier: 'haiku', why: 'short read-only lookup' }
  if (WEAK.test(head)) return { tier: 'opus', why: 'design/review keyword' }
  if (isShortRead && LOOKUP.test(head)) return { tier: 'haiku', why: 'short read-only lookup' }
  return undefined
}

// The router's own pick, held to the highest model the settings allow.
function capTier(tier: Tier, max: string): Tier {
  const order: Tier[] = ['haiku', 'sonnet', 'opus']
  const limit = order.indexOf(max as Tier)
  return limit >= 0 && order.indexOf(tier) > limit ? order[limit] : tier
}

function short(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > 80 ? `${one.slice(0, 79)}…` : one
}

const two = (n: number) => String(n).padStart(2, '0')

// Time of day, fixed when the row is drawn so it never goes stale.
function clock(ms: number): string {
  if (typeof Date !== 'function') return '--:--'
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

function stamp(ms: number): string {
  if (typeof Date !== 'function') return String(ms)
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

type Ran = { deny?: string; isError?: boolean }

// The log file: <config folder>/mod-logs/model-router.log, newest last. It
// holds names, models, reasons and lengths, never a task or a prompt.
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

async function record($: any, entry: Omit<Decision, 'at'>): Promise<void> {
  try {
    const at: number = await $.clock.now()
    await update($, decisions, (list: Decision[] = []) => [...list, { ...entry, at }].slice(-MAX))
  } catch (err) {
    await note($, `could not record the decision: ${String(err)}`)
  }
}

async function findPending($: any, agent: string, task: string, model: string): Promise<Decision | undefined> {
  const list: Decision[] = await read($, pending)
  const now: number = await $.clock.now()
  return list.find(p => p.agent === agent && p.task === task && p.model === model && now - p.at < RESEND_MS)
}

// Runs the call, then counts it only if it ran. A rewritten call waits in
// `pending` until it runs, so a blocked first attempt is not counted and its
// resend keeps the decision that rewrote it.
async function settle(
  $: any,
  entry: Omit<Decision, 'at'>,
  call: () => Promise<Ran>,
  isTracked: boolean,
): Promise<Ran> {
  if (!isTracked) return call()
  const isRouted = entry.outcome === 'rule' || entry.outcome === 'classifier'
  if (isRouted) {
    const at: number = await $.clock.now()
    await update($, pending, (list: Decision[] = []) => [...list, { ...entry, at }].slice(-PENDING_MAX))
  }
  const ran = await call()
  if (ran.deny !== undefined || ran.isError === true) {
    const reason = ran.deny !== undefined ? `denied, ${ran.deny.length} chars of reason` : 'error result'
    await note($, `not counted, the call did not run (${entry.agent} -> ${entry.model ?? 'none'}, ${reason})`)
    return ran
  }
  await update($, pending, (list: Decision[] = []) =>
    list.filter(p => !(p.agent === entry.agent && p.task === entry.task && p.model === entry.model)),
  )
  await record($, entry)
  await note($, `counted: ${entry.outcome} (${entry.agent} -> ${entry.model ?? 'none'}, ${entry.why})`)
  return ran
}

export const register: Register = (on, options) => {
  let skip: string[], isOn: boolean, hasRules: boolean, hasClassifier: boolean
  let maxTier: string, hasDashboard: boolean, hasOverview: boolean
  useSettings(options, (o: any) => {
    skip = String(o.skipAgents ?? '').split(',').map(s => s.trim()).filter(Boolean)
    isOn = o.enabled !== false
    hasRules = o.useRules !== false
    hasClassifier = o.classifier !== false
    maxTier = String(o.maxTier ?? 'opus')
    hasDashboard = o.dashboard !== false
    hasOverview = o.overview !== false
    isLogOn = o.logFile !== false
  })

  on('session.start', async ($, e, next) => {
    await loadSettings($)
    await $.command.register({
      name: 'model-router',
      description: 'Open the model-router dashboard',
    })
    await note($, `loaded: router=${isOn} rules=${hasRules} dashboard=${hasDashboard} skip=[${skip.join(',')}]`)
    return next(e)
  })

  on('command.run', { command: 'model-router' }, async $ => {
    if (!hasDashboard) {
      await note($, 'dashboard skipped, option off')
      return { text: 'The dashboard is turned off in settings.' }
    }
    const opened = await $.ui.open({ id: PANE, title: 'Model router' })
    if (!opened.isPlaced) {
      await note($, `dashboard not drawn: ${opened.reason}`)
      return { text: `The dashboard could not open: ${opened.reason}` }
    }
    await note($, 'dashboard opened')
    return { text: 'Model router dashboard opened.' }
  })

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!isOn) {
      $.ui.log('model-router: prompt rule skipped, option off', { to: 'debug' })
      return r
    }
    return { sections: [...r.sections, { id: `${$.plugin.name}:rule`, text: RULE, scope: 'session' as const }] }
  })

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const agent = e.subagent_type ?? 'default'
    const task = short(e.description)
    const left = (why: string) =>
      settle($, { agent, task, model: null, outcome: 'left-alone', why }, () => next(e), hasDashboard)

    await note($, `agent call: type=${agent} model=${e.model ?? 'unset'} promptChars=${e.prompt.length}`)
    if (!hasDashboard) await note($, 'not recording, dashboard option off')

    if (!isOn) {
      await note($, 'skipped, option off')
      return left('router is off')
    }
    if (e.model !== undefined) {
      await note($, `skipped, model already ${e.model}`)
      // A rewritten call sent again keeps the decision that rewrote it.
      const hit = hasDashboard ? await findPending($, agent, task, e.model) : undefined
      if (hit !== undefined) await note($, `resend of a rewritten call, keeping its decision (${hit.outcome})`)
      const entry: Omit<Decision, 'at'> = hit
        ? { agent, task, model: e.model, outcome: hit.outcome, why: hit.why }
        : { agent, task, model: e.model, outcome: 'claude', why: 'model set on the call' }
      return settle($, entry, () => next(e), hasDashboard)
    }
    if (e.subagent_type === 'fork') {
      await note($, 'skipped, fork inherits the parent model')
      return left('a fork uses the parent model')
    }
    if (e.subagent_type !== undefined && skip.includes(e.subagent_type)) {
      await note($, `skipped, ${e.subagent_type} keeps its own model`)
      return left('this agent keeps its own model')
    }
    try {
      if (hasRules) {
        const found = byRule(e.description, e.prompt)
        if (found !== undefined) {
          const tier = capTier(found.tier, maxTier)
          const hit = { tier, why: tier === found.tier ? found.why : `${found.why}, capped at ${tier}` }
          $.ui.status(`routed: ${hit.tier}`)
          await note($, `${hit.tier} by rule (${hit.why})`)
          return settle(
            $,
            { agent, task, model: hit.tier, outcome: 'rule', why: hit.why },
            () => next({ ...e, model: hit.tier }),
            hasDashboard,
          )
        }
        await note($, 'no rule matched, asking the classifier')
      }
      if (!hasClassifier) {
        await note($, 'skipped, no rule matched and the classifier is off')
        return left('no rule matched, classifier off')
      }
      const label = await $.model.classify(`${e.description}\n\n${e.prompt}`.slice(0, 4000), LABELS, { model: 'haiku' })
      const named = label?.split(':')[0] as Tier | undefined
      if (named === undefined) {
        await note($, 'skipped, classifier named no tier')
        return left('the classifier named no model')
      }
      const tier = capTier(named, maxTier)
      $.ui.status(`routed: ${tier}`)
      await note($, `${tier} by classifier`)
      return settle(
        $,
        { agent, task, model: tier, outcome: 'classifier', why: 'chosen by the classifier' },
        () => next({ ...e, model: tier }),
        hasDashboard,
      )
    } catch (err) {
      await note($, `failed: ${String(err)}`)
      return left('routing failed')
    }
  })

  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) => arrange($, e, next))

  // One short line above the prompt; /model-router has the full dashboard.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!hasOverview) {
      $.ui.log('model-router: overview hidden, option off', { to: 'debug' })
      return next(e)
    }
    const { Box, Text } = $.ui.resolve(e)
    const list = await read($, decisions)
    const n = (tier: string) => list.filter(d => d.model === tier).length
    const nRouted = list.filter(d => d.outcome === 'rule' || d.outcome === 'classifier').length

    return (
      <Box gap={2} flexWrap="wrap">
        <Box>
          <Text dimColor>Router </Text>
          <Text color={isOn ? 'success' : 'warning'}>{isOn ? 'on' : 'off'}</Text>
        </Box>
        {list.length === 0 ? (
          <Text dimColor>no subagents yet</Text>
        ) : (
          <Box gap={2}>
            <Text>{`${list.length} subagents, ${nRouted} routed`}</Text>
            <Text dimColor>{`haiku ${n('haiku')} · sonnet ${n('sonnet')} · opus ${n('opus')}`}</Text>
          </Box>
        )}
        <Text dimColor>/model-router for details</Text>
        {controls($, $.ui.resolve(e))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Progress, Button } = ui
    const list = await read($, decisions)

    const total = list.length
    const count = (o: Outcome) => list.filter(d => d.outcome === o).length
    const nRouted = count('rule') + count('classifier')
    const nClaude = count('claude')
    const nLeft = count('left-alone')
    const tiers: Tier[] = ['haiku', 'sonnet', 'opus']
    const nOther = list.filter(d => d.model !== null && !tiers.includes(d.model as Tier)).length
    const nDefault = list.filter(d => d.model === null).length
    const pct = (n: number) => (total === 0 ? 0 : Math.round((100 * n) / total))

    const columns = e.props.bodyColumns ?? 80
    const isWide = columns >= 76
    const room = Math.max(2, Math.floor(((e.viewport?.rows ?? 24) - 18) / 2))
    const recent = list.slice(-room).reverse()

    const how: Record<Outcome, string> = {
      rule: 'rule',
      classifier: 'classifier',
      claude: 'Claude',
      'left-alone': 'left alone',
    }

    const stat = (n: number, label: string) => (
      <Box flexDirection="column" borderStyle="round" paddingX={1} flexGrow={1}>
        <Text bold size="heading">{n}</Text>
        <Text dimColor>{label}</Text>
      </Box>
    )

    const bar = (label: string, n: number) => (
      <Progress label={label} value={n} max={Math.max(total, 1)} valueText={`${n} (${pct(n)}%)`} />
    )

    const body = (
      <Box flexDirection="column" gap={1}>
        {hasDashboard ? null : <Text color="warning">Recording is off (the Keep the dashboard setting), so no new decisions appear.</Text>}
        <Box flexDirection="column">
          <Box gap={1}>
            <Text bold size="heading">Model router</Text>
            <Text color={isOn ? 'success' : 'warning'}>{isOn ? '● On' : '○ Off'}</Text>
          </Box>
          <Text dimColor>
            Picks haiku, sonnet or opus for each subagent Claude starts, so small jobs do not run on a big model.{' '}
            {total >= MAX ? `Counts cover the latest ${MAX} subagents.` : 'Counts are for this session.'}
          </Text>
          <Text dimColor>
            Keyword rules {hasRules ? 'on' : 'off'} · Left alone: {skip.length > 0 ? skip.join(', ') : 'none'}
          </Text>
        </Box>

        {total === 0 ? (
          <Box flexDirection="column" borderStyle="round" paddingX={1}>
            <Text bold>No subagents yet</Text>
            <Text dimColor>
              When Claude starts a subagent, it appears here with the model it runs on and why that model was chosen.
            </Text>
          </Box>
        ) : (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="column">
              <Text bold>Subagents</Text>
              <Box gap={1}>
                {stat(total, 'started')}
                {stat(nRouted, 'routed')}
                {stat(nClaude, 'set by Claude')}
                {stat(nLeft, 'left alone')}
              </Box>
            </Box>

            <Box flexDirection="column">
              <Text bold>Models used</Text>
              {bar('haiku', list.filter(d => d.model === 'haiku').length)}
              {bar('sonnet', list.filter(d => d.model === 'sonnet').length)}
              {bar('opus', list.filter(d => d.model === 'opus').length)}
              {nOther > 0 ? bar('other models', nOther) : null}
              {bar('default or inherited model', nDefault)}
            </Box>

            <Box flexDirection="column">
              <Box justifyContent="space-between">
                <Text bold>Latest decisions</Text>
                <Button
                  key="clear"
                  label="Clear"
                  hotkey="c"
                  onPress={() => update($, decisions, () => [])}
                />
              </Box>
              <Box gap={1}>
                <Box width={6}><Text dimColor>Time</Text></Box>
                {isWide ? <Box width={12}><Text dimColor>Agent</Text></Box> : null}
                <Box width={8}><Text dimColor>Model</Text></Box>
                <Box width={11}><Text dimColor>Decided by</Text></Box>
                <Box flexGrow={1}><Text dimColor>Task and reason</Text></Box>
              </Box>
              {recent.map(d => (
                <Box gap={1}>
                  <Box width={6}><Text dimColor>{clock(d.at)}</Text></Box>
                  {isWide ? <Box width={12}><Text wrap="truncate">{d.agent}</Text></Box> : null}
                  <Box width={8}><Text bold>{d.model ?? '—'}</Text></Box>
                  <Box width={11}><Text dimColor={d.outcome === 'left-alone'}>{how[d.outcome]}</Text></Box>
                  <Box flexGrow={1} flexDirection="column">
                    <Text wrap="truncate">{d.task}</Text>
                    <Text dimColor wrap="truncate">{d.why}</Text>
                  </Box>
                </Box>
              ))}
            </Box>

            <Text dimColor>
              Decided by: rule = a keyword matched · classifier = a small model chose · Claude = it set the model itself · left alone = the router set no model, so the agent uses its own or the default.
            </Text>
          </Box>
        )}
      </Box>
    )
    return detailsPane($, ui, body)
  })
}
