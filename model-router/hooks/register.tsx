import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Decision, Outcome } from '../types'

type Tier = 'haiku' | 'sonnet' | 'opus'

const PANE = 'model-router'
const MAX = 300 // decisions kept for the dashboard

// Change the tag when a decision's fields change: it declines what an earlier
// version stored, which outlives a reload.
const decisions = atom({ plugin: 'model-router', key: 'decisions' } as const, [], { shape: 'decisions-1' })

const RULE = [
  'When you delegate with the Agent tool, set its `model`:',
  '- haiku: lookups, searches, listing, reading many files.',
  '- sonnet: well-specified edits, tests, docs, renames.',
  '- opus: design, hard debugging, review.',
  'An agent type that already fixes a model needs none.',
].join('\n')

const LABELS = ['haiku: lookup, search or listing', 'sonnet: well-specified edit, test or docs', 'opus: design, hard debugging or review'] as const

const OPUS = /\b(design|architect\w*|root[- ]cause|review|audit|trade-?offs?|debug\w*)\b/i
const LOOKUP = /\b(find|where|list|search|grep|look ?up|which|what does|read)\b/i
const CHANGE = /\b(edit|write|implement|fix|change|refactor|create|add|delete|remove|rename|update)\b/i

function byRule(description: string, prompt: string): { tier: Tier; why: string } | undefined {
  const head = `${description}\n${prompt.slice(0, 300)}`
  if (OPUS.test(head)) return { tier: 'opus', why: 'design/review keyword' }
  if (prompt.length < 400 && LOOKUP.test(head) && !CHANGE.test(head)) return { tier: 'haiku', why: 'short read-only lookup' }
  return undefined
}

function short(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > 80 ? `${one.slice(0, 79)}…` : one
}

function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 10) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  return `${Math.floor(m / 60)}h ago`
}

// Declared at the top of the file: the engine only lets `$` be passed to a
// function declared here (or imported), not to one inside `register`.
async function record($: any, entry: Omit<Decision, 'at'>): Promise<void> {
  try {
    const at: number = await $.clock.now()
    await update($, decisions, (list: Decision[] = []) => [...list, { ...entry, at }].slice(-MAX))
  } catch (err) {
    $.ui.log(`model-router: could not record the decision: ${String(err)}`, { to: 'debug' })
  }
}

// A call the router rewrote comes back with its model set when auto mode asks
// for it to be sent again. That second call is the same decision, not a new one.
async function isResend($: any, agent: string, task: string, model: string): Promise<boolean> {
  const list: Decision[] = await read($, decisions)
  const now: number = await $.clock.now()
  return list.some(
    d =>
      d.agent === agent &&
      d.task === task &&
      d.model === model &&
      (d.outcome === 'rule' || d.outcome === 'classifier') &&
      now - d.at < 120000,
  )
}

export const register: Register = (on, options) => {
  const skip = String(options.skipAgents ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const isOn = options.enabled !== false
  const hasRules = options.useRules !== false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'model-router',
      description: 'Open the model-router dashboard',
    })
    return next(e)
  })

  on('command.run', { command: 'model-router' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: 'Model router' })
    if (!opened.isPlaced) {
      $.ui.log(`model-router: dashboard not drawn: ${opened.reason}`, { to: 'debug' })
      return { text: `The dashboard could not open: ${opened.reason}` }
    }
    $.ui.log('model-router: dashboard opened', { to: 'debug' })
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
    const left = (why: string) => record($, { agent, task, model: null, outcome: 'left-alone', why })

    if (!isOn) {
      $.ui.log('model-router: skipped, option off', { to: 'debug' })
      await left('router is off')
      return next(e)
    }
    if (e.model !== undefined) {
      $.ui.log(`model-router: skipped, model already ${e.model}`, { to: 'debug' })
      if (await isResend($, agent, task, e.model)) {
        $.ui.log('model-router: not counted again, this is a rewritten call sent a second time', { to: 'debug' })
      } else {
        await record($, { agent, task, model: e.model, outcome: 'claude', why: 'model set on the call' })
      }
      return next(e)
    }
    if (e.subagent_type === 'fork') {
      $.ui.log('model-router: skipped, fork inherits the parent model', { to: 'debug' })
      await left('a fork uses the parent model')
      return next(e)
    }
    if (e.subagent_type !== undefined && skip.includes(e.subagent_type)) {
      $.ui.log(`model-router: skipped, ${e.subagent_type} keeps its own model`, { to: 'debug' })
      await left('this agent keeps its own model')
      return next(e)
    }
    try {
      if (hasRules) {
        const hit = byRule(e.description, e.prompt)
        if (hit !== undefined) {
          $.ui.status(`routed: ${hit.tier}`)
          $.ui.log(`model-router: ${hit.tier} by rule (${hit.why}) for "${e.description}"`, { to: 'debug' })
          await record($, { agent, task, model: hit.tier, outcome: 'rule', why: hit.why })
          return next({ ...e, model: hit.tier })
        }
        $.ui.log('model-router: no rule matched, asking the classifier', { to: 'debug' })
      }
      const label = await $.model.classify(`${e.description}\n\n${e.prompt}`.slice(0, 4000), LABELS, { model: 'haiku' })
      const tier = label?.split(':')[0] as Tier | undefined
      if (tier === undefined) {
        $.ui.log('model-router: skipped, classifier named no tier', { to: 'debug' })
        await left('the classifier named no model')
        return next(e)
      }
      $.ui.status(`routed: ${tier}`)
      $.ui.log(`model-router: ${tier} by classifier for "${e.description}"`, { to: 'debug' })
      await record($, { agent, task, model: tier, outcome: 'classifier', why: 'chosen by the classifier' })
      return next({ ...e, model: tier })
    } catch (err) {
      $.ui.log(`model-router: failed: ${String(err)}`, { to: 'debug' })
      await left('routing failed')
      return next(e)
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress, Button } = $.ui.resolve(e)
    const list = await read($, decisions)
    const now: number = await $.clock.now()

    const total = list.length
    const count = (o: Outcome) => list.filter(d => d.outcome === o).length
    const nRouted = count('rule') + count('classifier')
    const nClaude = count('claude')
    const nLeft = count('left-alone')
    const tiers: Tier[] = ['haiku', 'sonnet', 'opus']
    const nOther = list.filter(d => d.model !== null && !tiers.includes(d.model as Tier)).length
    const nOwn = list.filter(d => d.model === null).length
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

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Box gap={1}>
            <Text bold size="heading">Model router</Text>
            <Text color={isOn ? 'success' : 'warning'}>{isOn ? '● On' : '○ Off'}</Text>
          </Box>
          <Text dimColor>
            Picks haiku, sonnet or opus for each subagent Claude starts, so small jobs do not run on a big model. Counts are for this session.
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
              {bar("agent's own model", nOwn)}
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
                <Box width={9}><Text dimColor>When</Text></Box>
                {isWide ? <Box width={12}><Text dimColor>Agent</Text></Box> : null}
                <Box width={8}><Text dimColor>Model</Text></Box>
                <Box width={11}><Text dimColor>Decided by</Text></Box>
                <Box flexGrow={1}><Text dimColor>Task and reason</Text></Box>
              </Box>
              {recent.map(d => (
                <Box gap={1}>
                  <Box width={9}><Text dimColor>{age(now - d.at)}</Text></Box>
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
              Decided by: rule = a keyword matched · classifier = a small model chose · Claude = it set the model itself · left alone = the agent keeps its own model.
            </Text>
          </Box>
        )}
      </Box>
    )
  })
}
