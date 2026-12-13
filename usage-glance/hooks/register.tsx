import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { arrange, controls, detailsPane, loadSettings, useSettings } from './bar.tsx'

import type { Snapshot } from '../types'

const MOD = 'usage-glance'
const PANE = 'usage-glance'
const LOG_MAX = 200000 // characters kept in the log file

// Change the tag when the snapshot's fields change: it declines what an
// earlier version stored, which outlives a reload.
const snapshot = atom({ plugin: 'usage-glance', key: 'snapshot' } as const, null, { shape: 'snapshot-2' })

const two = (n: number) => String(n).padStart(2, '0')

function stamp(ms: number): string {
  if (typeof Date !== 'function') return String(ms)
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

// The log file: <config folder>/mod-logs/usage-glance.log, newest last. It
// holds loads, skips and failures, never a figure or text from the session.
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

// Reads the engine's figures and stores them. Called from handlers, never
// from a render.
async function capture($: any): Promise<void> {
  try {
    // The summary breakdown is estimated locally (no request) and names the
    // window auto-compact really uses, which can be smaller than the model's.
    const u = await $.session.usage({ breakdown: 'summary' })
    const bd = u.context.breakdown
    const at: number = await $.clock.now()
    const next: Snapshot = {
      at,
      tokens: u.context.tokens ?? null,
      window: u.context.window,
      compactAt: bd?.isAutoCompactEnabled ? (bd.autoCompactThreshold ?? null) : null,
      compactWindow: bd?.rawMaxTokens ?? null,
      compactSource: bd?.autocompactSource ?? null,
      percent: u.context.percent ?? null,
      limits: (u.rateLimits ?? []).map((l: any) => ({
        kind: l.kind,
        percentUsed: l.percentUsed,
        resetsAt: l.resetsAt ?? null,
      })),
      usd: u.cost?.usd ?? null,
      hasUnknownPrice: u.cost?.hasUnknownPrice === true,
      cacheWarm: u.promptCache?.isWarm ?? null,
      cacheExpiresAt: u.promptCache?.expiresAt ?? null,
      cacheTtl: u.promptCache?.ttl ?? null,
    }
    await update($, snapshot, () => next)
  } catch (err) {
    await note($, `could not read the usage figures: ${String(err)}`)
  }
}

function tokensText(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

const LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }
const label = (kind: string) => LABELS[kind] ?? kind

function inText(ms: number): string {
  if (ms <= 0) return 'now'
  const min = Math.round(ms / 60000)
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  if (h < 48) return `${h}h${two(min % 60)}m`
  return `${Math.floor(h / 24)}d${h % 24}h`
}

// Resets are ISO timestamps: show how long is left, counted from `now`.
function resetText(iso: string | null, now: number): string {
  if (iso === null || typeof Date !== 'function') return ''
  const at = new Date(iso).getTime()
  return Number.isNaN(at) ? '' : ` ↻${inText(at - now)}`
}

// Set from the settings when the module loads.
let warnAt = 70
let dangerAt = 90

function pctColor(p: number): 'success' | 'warning' | 'error' {
  return p >= dangerAt ? 'error' : p >= warnAt ? 'warning' : 'success'
}

export const register: Register = (on, options) => {
  let isOn: boolean, hasPane: boolean, hasLimits: boolean, hasCost: boolean, hasCache: boolean
  useSettings(options, (o: any) => {
    isOn = o.enabled !== false
    hasPane = o.dashboard !== false
    isLogOn = o.logFile !== false
    warnAt = Number(o.warnAt) || 70
    dangerAt = Number(o.dangerAt) || 90
    hasLimits = o.showLimits !== false
    hasCost = o.showCost !== false
    hasCache = o.showCache !== false
  })

  on('session.start', async ($, e, next) => {
    await loadSettings($)
    await $.command.register({
      name: 'glance',
      description: 'Open every context, plan limit, cost and cache figure in a pane',
    })
    await capture($)
    await note($, `loaded: line=${isOn} pane=${hasPane}`)
    return next(e)
  })

  // The engine raises this whenever a figure moves; keep the line current.
  on('session.measure', async ($, e, next) => {
    if (isOn || hasPane) await capture($)
    return next(e)
  })

  on('command.run', { command: 'glance' }, async $ => {
    if (!hasPane) {
      await note($, '/glance skipped, option off')
      return { text: 'The /glance pane is turned off in settings.' }
    }
    await capture($)
    const opened = await $.ui.open({ id: PANE, title: 'Usage' })
    if (!opened.isPlaced) {
      await note($, `pane not drawn: ${opened.reason}`)
      return { text: `The pane could not open: ${opened.reason}` }
    }
    return { text: 'Usage pane opened.' }
  })

  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) => arrange($, e, next))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!isOn) {
      $.ui.log(`${MOD}: line hidden, option off`, { to: 'debug' })
      return next(e)
    }
    const s = await read($, snapshot)
    const now: number = await $.clock.now()
    const { Box, Text } = $.ui.resolve(e)

    if (s === null) {
      return (
        <Box gap={2} flexWrap="wrap">
          <Text dimColor>Usage: waiting</Text>
          {controls($, $.ui.resolve(e))}
        </Box>
      )
    }

    const hasLine = (x: unknown) => x !== null
    // Measure against where compaction runs; the model window is the fallback.
    const cw = s.compactWindow !== null && s.compactWindow < s.window ? s.compactWindow : s.window
    const cp = s.tokens === null ? null : Math.min(100, Math.round((100 * s.tokens) / cw))
    return (
      <Box gap={2} flexWrap="wrap">
        <Box>
          <Text dimColor>Ctx </Text>
          {cp === null ? (
            <Text dimColor>–/{tokensText(cw)}</Text>
          ) : (
            <Text color={pctColor(cp)}>{`${cp}% ${tokensText(s.tokens ?? 0)}/${tokensText(cw)}`}</Text>
          )}
        </Box>
        {(hasLimits ? s.limits : []).map(l => (
          <Box>
            <Text dimColor>{label(l.kind) + " "}</Text>
            <Text color={pctColor(l.percentUsed)}>{`${l.percentUsed}%`}</Text>
            <Text dimColor>{resetText(l.resetsAt, now)}</Text>
          </Box>
        ))}
        {hasCost && hasLine(s.usd) ? (
          <Box>
            <Text>{`$${(s.usd ?? 0).toFixed(2)}${s.hasUnknownPrice ? "*" : ""}`}</Text>
          </Box>
        ) : null}
        {hasCache && hasLine(s.cacheWarm) ? (
          <Box>
            <Text dimColor>cache </Text>
            <Text>{s.cacheWarm ? (s.cacheExpiresAt === null ? "warm" : inText(s.cacheExpiresAt - now)) : "cold"}</Text>
          </Box>
        ) : null}
        {controls($, $.ui.resolve(e))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Progress } = ui
    const now: number = await $.clock.now()
    // A render only reads: ask the engine for the figures and the breakdown.
    let u: any
    try {
      u = await $.session.usage({ breakdown: 'summary', columns: e.props.bodyColumns ?? 80 })
    } catch (err) {
      return detailsPane($, ui, <Text color="error">The usage figures could not be read.</Text>)
    }
    const ctx = u.context
    const bd = ctx.breakdown
    const limits: any[] = u.rateLimits ?? []
    const cache = u.promptCache
    const window = bd?.rawMaxTokens ?? ctx.window
    const used = bd?.totalTokens ?? ctx.tokens ?? 0
    const rows = Math.max(3, Math.floor(((e.viewport?.rows ?? 24) - 16) / 2))

    const heading = (text: string) => <Text bold>{text}</Text>
    const line = (name: string, value: string) => (
      <Box gap={1}>
        <Box width={14}><Text dimColor>{name}</Text></Box>
        <Text>{value}</Text>
      </Box>
    )
    const top = (list: { name: string; tokens: number }[] | undefined, n: number) =>
      [...(list ?? [])].sort((a, b) => b.tokens - a.tokens).slice(0, n)

    const api = bd?.apiUsage
    const apiNums: [string, number][] = api
      ? Object.entries(api).filter((p): p is [string, number] => typeof p[1] === 'number')
      : []

    const body = (
      <Box flexDirection="column" gap={1}>
        <Box gap={1}>
          <Text bold size="heading">Usage</Text>
          <Text dimColor>Everything the engine reports for this session</Text>
        </Box>

        <Box flexDirection="column">
          {heading('Context window')}
          <Progress
            label={bd?.modelLabel ?? bd?.model ?? 'context'}
            value={Math.min(used, window)}
            max={Math.max(window, 1)}
            valueText={`${tokensText(used)} of ${tokensText(window)} (${bd?.percentage ?? ctx.percent ?? 0}%)`}
          />
          {window < ctx.window ? line('Model window', `${tokensText(ctx.window)}, compaction runs at ${tokensText(window)}`) : null}
          {bd?.isAutoCompactEnabled
            ? line('Auto-compact', bd.autoCompactThreshold === undefined ? 'on' : `at ${tokensText(bd.autoCompactThreshold)}`)
            : line('Auto-compact', 'off')}
          {bd ? line('Window source', String(bd.autocompactSource)) : null}
          {ctx.tokens === undefined ? line('Last response', 'none yet in this window') : line('Last response', `${tokensText(ctx.tokens)} input tokens`)}
        </Box>

        {bd ? (
          <Box flexDirection="column">
            {heading('By category')}
            {bd.categories.map((c: any) => (
              <Box gap={1}>
                <Box width={22}><Text wrap="truncate">{c.name}</Text></Box>
                <Box width={7}><Text>{tokensText(c.tokens)}</Text></Box>
                <Text dimColor>{c.isDeferred ? 'on demand' : ''}</Text>
              </Box>
            ))}
          </Box>
        ) : null}

        <Box flexDirection="column">
          {heading('Plan limits')}
          {limits.length === 0 ? (
            <Text dimColor>None reported (not a subscription, or no response yet)</Text>
          ) : (
            limits.map((l: any) => (
              <Progress
                label={label(l.kind)}
                value={Math.min(l.percentUsed, 100)}
                max={100}
                valueText={`${l.percentUsed}%${resetText(l.resetsAt ?? null, now)}`}
              />
            ))
          )}
        </Box>

        <Box flexDirection="column">
          {heading('Cost and cache')}
          {u.cost
            ? line('Cost', `$${u.cost.usd.toFixed(4)}${u.cost.hasUnknownPrice ? ' (a model has no known price)' : ''} · an estimate, not the bill`)
            : line('Cost', 'not tracked here')}
          {cache
            ? line(
                'Prompt cache',
                `${cache.isWarm ? 'warm' : 'cold'} · lives ${cache.ttl}${cache.expiresAt === undefined ? '' : ` · expires in ${inText(cache.expiresAt - now)}`}`,
              )
            : line('Prompt cache', 'nothing cached yet')}
          {cache?.recacheTokens === undefined ? null : line('If cold', `${tokensText(cache.recacheTokens)} tokens cached again`)}
          {cache?.lastMissCauses && cache.lastMissCauses.length > 0 ? line('Last miss', cache.lastMissCauses.join(', ')) : null}
          {line('Session start', stamp(u.startedAt))}
        </Box>

        {apiNums.length > 0 ? (
          <Box flexDirection="column">
            {heading('Last response tokens')}
            <Text>{apiNums.map(([k, v]) => `${k} ${tokensText(v)}`).join(' · ')}</Text>
          </Box>
        ) : null}

        {bd && bd.memoryFiles.length > 0 ? (
          <Box flexDirection="column">
            {heading(`Memory files (${bd.memoryFiles.length})`)}
            {top(bd.memoryFiles.map((f: any) => ({ name: String(f.path).split(/[\\/]/).slice(-2).join('/'), tokens: f.tokens })), rows).map(f => (
              <Text wrap="truncate">{`${tokensText(f.tokens).padEnd(6)}${f.name}`}</Text>
            ))}
          </Box>
        ) : null}

        {bd && bd.mcpTools.length > 0 ? (
          <Box flexDirection="column">
            {heading(`MCP tools (${bd.mcpTools.length})`)}
            {top(bd.mcpTools.map((t: any) => ({ name: `${t.serverName}: ${t.name}${t.isLoaded ? '' : ' (not loaded)'}`, tokens: t.tokens })), rows).map(t => (
              <Text wrap="truncate">{`${tokensText(t.tokens).padEnd(6)}${t.name}`}</Text>
            ))}
          </Box>
        ) : null}

        {bd && bd.systemTools && bd.systemTools.length > 0 ? (
          <Box flexDirection="column">
            {heading(`System tools (${bd.systemTools.length})`)}
            {top(bd.systemTools, rows).map(t => (
              <Text wrap="truncate">{`${tokensText(t.tokens).padEnd(6)}${t.name}`}</Text>
            ))}
          </Box>
        ) : null}

        {bd && bd.systemPromptSections && bd.systemPromptSections.length > 0 ? (
          <Box flexDirection="column">
            {heading(`System prompt (${bd.systemPromptSections.length} sections)`)}
            {top(bd.systemPromptSections, rows).map(t => (
              <Text wrap="truncate">{`${tokensText(t.tokens).padEnd(6)}${t.name}`}</Text>
            ))}
          </Box>
        ) : null}

        {bd && bd.agents.length > 0 ? (
          <Box flexDirection="column">
            {heading(`Agents (${bd.agents.length})`)}
            {top(bd.agents.map((a: any) => ({ name: String(a.agentType ?? a.name ?? 'agent'), tokens: a.tokens })), rows).map(a => (
              <Text wrap="truncate">{`${tokensText(a.tokens).padEnd(6)}${a.name}`}</Text>
            ))}
          </Box>
        ) : null}

        <Text dimColor>Lists show the heaviest entries that fit; the counts in each heading are complete.</Text>
      </Box>
    )
    return detailsPane($, ui, body)
  })
}
