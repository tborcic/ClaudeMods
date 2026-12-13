import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { arrange, controls, detailsPane, loadSettings, useSettings } from './bar.tsx'

const MOD = 'prompt-polish'
const original = atom({ plugin: 'prompt-polish', key: 'original' } as const, null)
const isBusy = atom({ plugin: 'prompt-polish', key: 'isBusy' } as const, false)
// The model picked for this session (the dropdown); null means the settings decide.
const chosenModel = atom({ plugin: 'prompt-polish', key: 'chosenModel' } as const, null)
// `current` is whatever model the conversation is on when the rewrite runs.
const MODELS = ['haiku', 'sonnet', 'opus', 'current']
const isContexting = atom({ plugin: 'prompt-polish', key: 'isContexting' } as const, false)
const isSuggesting = atom({ plugin: 'prompt-polish', key: 'isSuggesting' } as const, false)

// Set from the settings when the module loads.
let style = 'balanced'
const STYLES: Record<string, string> = {
  concise: ' Keep the rewrite as short as the draft allows.',
  balanced: '',
  detailed: ' Spell out the steps and what done looks like, as far as the draft implies them.',
}

const TIMEOUT_MS = 60000
const LOG_MAX = 200000 // characters kept in the log file

const SYSTEM = [
  "Rewrite the user's rough draft prompt into a clear, well-structured prompt for a coding assistant.",
  'Keep their intent and every detail they gave. Do not add requirements, files or names they did not mention.',
  'Fix wording, order the steps, and say what done looks like only if the draft implies it.',
  'Answer with the rewritten prompt alone, no preface, no quotes, no commentary.',
].join(' ')

const SUGGEST_SYSTEM = [
  "You write the next prompt a user could send to a coding assistant, based on the assistant's last reply.",
  "Write it in the user's voice, as one clear request that follows naturally from that reply: the most useful next step.",
  "Use only what the reply mentions. Do not invent files, names or requirements.",
  "Answer with the prompt alone, no preface, no quotes, no commentary.",
].join(" ")
const CONTEXT_SYSTEM = [
  "Rewrite the user's rough draft prompt into a clear, specific prompt for a coding assistant, using the assistant's last reply as context.",
  "Resolve vague references in the draft (\"that\", \"the second one\", \"fix it\") to what the reply actually says. Keep the user's intent and every detail they gave.",
  "Use only what the reply and the draft mention. Do not invent files, names or requirements.",
  "Examples. Reply listed options 1 to 3; draft \"do the second one\" becomes \"Implement option 2 from your last reply: add the retry wrapper in client.ts.\" Reply reported a failing test; draft \"fix it\" becomes \"Fix the failing parseDate test you reported by handling empty strings.\"",
  "Answer with the rewritten prompt alone, no preface, no quotes, no commentary.",
].join(" ")
let replyMax = 12000 // characters of the last reply sent to the model
let rememberPick = false

const two = (n: number) => String(n).padStart(2, '0')

function stamp(ms: number): string {
  if (typeof Date !== 'function') return String(ms)
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

// The log file: <config folder>/mod-logs/prompt-polish.log, newest last. It
// holds names, lengths and errors, never the text of a draft.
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

// The dropdown's pick wins over the setting, for Improve, Improve C and /polish.
async function pickModel($: any, fallback: string): Promise<string> {
  const chosen = await read($, chosenModel)
  return chosen !== null && MODELS.includes(chosen) ? chosen : fallback
}

// The name to send to the engine for a picked or configured model.
async function resolveModel($: any, name: string): Promise<string> {
  return name === 'current' ? await $.session.model() : name
}

// Sets the session's pick (null goes back to the settings) and, when asked to,
// keeps it for later sessions.
async function setPick($: any, value: string | null): Promise<void> {
  await update($, chosenModel, () => value)
  await note($, `model for this session set to ${value ?? 'the default'}`)
  if (!rememberPick) return
  try {
    if (value === null) await $.store.delete('model')
    else await $.store.set('model', value)
  } catch (err) {
    await note($, `the pick was not saved for later sessions: ${String(err)}`)
  }
}

async function restorePick($: any): Promise<void> {
  if (!rememberPick || (await read($, chosenModel)) !== null) return
  try {
    const saved = await $.store.get('model')
    if (typeof saved === 'string' && MODELS.includes(saved)) await update($, chosenModel, () => saved)
  } catch (err) {
    await note($, `the saved model pick was not read: ${String(err)}`)
  }
}

async function isWorking($: any): Promise<boolean> {
  return (await read($, isBusy)) || (await read($, isSuggesting)) || (await read($, isContexting))
}

async function polish($: any, draft: string, model: string): Promise<string> {
  if (draft.trim() === '') {
    await note($, 'skipped, draft is empty')
    return 'Type a prompt first'
  }
  if (await isWorking($)) {
    await note($, 'skipped, a rewrite is already running')
    return 'Already improving'
  }
  await update($, isBusy, () => true)
  // The reply is about as long as the draft; leave room so it is not cut off.
  const maxTokens = Math.min(16000, Math.max(2048, Math.ceil(draft.length / 2) + 1024))
  await note($, `start, ${draft.length} chars, model ${model}, cap ${maxTokens} tokens`)
  try {
    const r = await $.model.complete({ model: await resolveModel($, model), system: SYSTEM + (STYLES[style] ?? ''), prompt: draft, maxTokens, timeoutMs: TIMEOUT_MS, thinking: false })
    if (!r.isAnswered || r.text.trim() === '') {
      await note($, `failed, ${r.isAnswered ? 'empty reply' : String(r.reason)}`)
      return 'Could not improve the prompt'
    }
    if (r.usage.output_tokens >= maxTokens) {
      await note($, `failed, the reply hit the ${maxTokens}-token cap`)
      return 'The rewrite was cut off, so your draft was kept'
    }
    const filled = await $.prompt.fill({ text: r.text.trim(), mode: 'replace' })
    if (!filled.isFilled) {
      await note($, 'failed, the box could not be filled')
      return 'Could not fill the prompt box'
    }
    await update($, original, () => draft)
    await note($, `done, ${r.text.length} chars, ${r.usage.output_tokens} output tokens`)
    return 'Prompt improved: review it, then send'
  } catch (err) {
    await note($, `failed: ${String(err)}`)
    return 'Could not improve the prompt'
  } finally {
    await update($, isBusy, () => false)
  }
}

// Offers a next prompt drawn from the assistant's latest reply. It fills the
// box like a rewrite does, and keeps what was there so Undo can bring it back.
async function suggest($: any, model: string): Promise<string> {
  if (await isWorking($)) {
    await note($, "suggest skipped, a rewrite is already running")
    return "Already working"
  }
  await update($, isSuggesting, () => true)
  try {
    const rows = await $.session.messages({ last: 20 })
    if (!Array.isArray(rows)) {
      await note($, "suggest failed, the conversation could not be read")
      return "Could not read the last response"
    }
    const reply = [...rows].reverse().find((m: any) => m.role === "assistant" && String(m.text).trim() !== "")
    if (reply === undefined) {
      await note($, "suggest skipped, no response to build on")
      return "No response to build on yet"
    }
    const text = String(reply.text).slice(-replyMax)
    const maxTokens = 1024
    await note($, `suggest start, reply ${text.length} chars, model ${model}`)
    const r = await $.model.complete({ model: await resolveModel($, model), system: SUGGEST_SYSTEM, prompt: text, maxTokens, timeoutMs: TIMEOUT_MS, thinking: false })
    if (!r.isAnswered || r.text.trim() === "") {
      await note($, `suggest failed, ${r.isAnswered ? "empty reply" : String(r.reason)}`)
      return "Could not suggest a prompt"
    }
    if (r.usage.output_tokens >= maxTokens) {
      await note($, `suggest failed, the reply hit the ${maxTokens}-token cap`)
      return "The suggestion was cut off, so it was dropped"
    }
    const before = (await $.prompt.read()).text
    const filled = await $.prompt.fill({ text: r.text.trim(), mode: "replace" })
    if (!filled.isFilled) {
      await note($, "suggest failed, the box could not be filled")
      return "Could not fill the prompt box"
    }
    await update($, original, () => before)
    await note($, `suggest done, ${r.text.length} chars, ${r.usage.output_tokens} output tokens, box had ${before.length} chars`)
    return "Suggested a prompt: edit it or send it"
  } catch (err) {
    await note($, `suggest failed: ${String(err)}`)
    return "Could not suggest a prompt"
  } finally {
    await update($, isSuggesting, () => false)
  }
}

// Rewrites the draft in the box using the assistant's latest reply as context.
async function polishWithReply($: any, draft: string, model: string): Promise<string> {
  if (draft.trim() === "") {
    await note($, "context rewrite skipped, draft is empty")
    return "Type a prompt first"
  }
  if (await isWorking($)) {
    await note($, "context rewrite skipped, a rewrite is already running")
    return "Already working"
  }
  await update($, isContexting, () => true)
  try {
    const rows = await $.session.messages({ last: 20 })
    if (!Array.isArray(rows)) {
      await note($, "context rewrite failed, the conversation could not be read")
      return "Could not read the last response"
    }
    const reply = [...rows].reverse().find((m: any) => m.role === "assistant" && String(m.text).trim() !== "")
    if (reply === undefined) {
      await note($, "context rewrite skipped, no response to build on")
      return "No response to build on yet"
    }
    const text = String(reply.text).slice(-replyMax)
    const maxTokens = Math.min(16000, Math.max(2048, Math.ceil(draft.length / 2) + 1024))
    await note($, `context rewrite start, draft ${draft.length} chars, reply ${text.length} chars, model ${model}`)
    const prompt = `Assistant's last reply:\n${text}\n\nDraft prompt:\n${draft}`
    const r = await $.model.complete({ model: await resolveModel($, model), system: CONTEXT_SYSTEM + (STYLES[style] ?? ''), prompt, maxTokens, timeoutMs: TIMEOUT_MS, thinking: false })
    if (!r.isAnswered || r.text.trim() === "") {
      await note($, `context rewrite failed, ${r.isAnswered ? "empty reply" : String(r.reason)}`)
      return "Could not improve the prompt"
    }
    if (r.usage.output_tokens >= maxTokens) {
      await note($, `context rewrite failed, the reply hit the ${maxTokens}-token cap`)
      return "The rewrite was cut off, so your draft was kept"
    }
    const filled = await $.prompt.fill({ text: r.text.trim(), mode: "replace" })
    if (!filled.isFilled) {
      await note($, "context rewrite failed, the box could not be filled")
      return "Could not fill the prompt box"
    }
    await update($, original, () => draft)
    await note($, `context rewrite done, ${r.text.length} chars, ${r.usage.output_tokens} output tokens`)
    return "Prompt improved with context: review it, then send"
  } catch (err) {
    await note($, `context rewrite failed: ${String(err)}`)
    return "Could not improve the prompt"
  } finally {
    await update($, isContexting, () => false)
  }
}

export const register: Register = (on, options) => {
  let model: string, suggestModel: string, contextDefault: string
  let isEnabled: boolean, hasSuggest: boolean, hasPicker: boolean
  useSettings(options, (o: any) => {
    isEnabled = o.enabled !== false
    hasSuggest = o.suggest !== false
    model = String(o.model ?? 'haiku')
    suggestModel = String(o.suggestModel ?? 'haiku')
    isLogOn = o.logFile !== false
    style = String(o.style ?? 'balanced')
    const contextModel = String(o.contextModel ?? 'same')
    contextDefault = contextModel === 'same' ? model : contextModel
    replyMax = Number(o.replyLength) || 12000
    rememberPick = o.rememberModel === true
    hasPicker = o.picker !== false
  })

  on('session.start', async ($, e, next) => {
    await loadSettings($)
    await $.command.register({
      name: 'polish',
      description: 'Rewrite the text after it (or the draft in the prompt box) into a clearer prompt',
    })
    // A reload keeps `$.state`, but an unfinished rewrite does not survive it:
    // clear the flag it would have cleared.
    await update($, isBusy, () => false)
    await update($, isSuggesting, () => false)
    await update($, isContexting, () => false)
    await restorePick($)
    await note($, `loaded: button=${isEnabled} model=${model} suggestModel=${suggestModel}`)
    return next(e)
  })

  // Once a prompt is sent, the saved draft is stale: drop it so Undo goes away.
  on('prompt.submit', async ($, e, next) => {
    if (!isEnabled) {
      $.ui.log('prompt-polish: submit hook skipped, option off', { to: 'debug' })
      return next(e)
    }
    if ((await read($, original)) !== null) {
      await update($, original, () => null)
      await note($, 'undo cleared, a prompt was sent')
    }
    return next(e)
  })

  on('command.run', { command: 'polish' }, async ($, e) => {
    if (!isEnabled) {
      await note($, '/polish skipped, option off')
      return { text: 'Improve is turned off in settings.' }
    }
    // Text after the command wins. The box may still hold the typed command.
    const typed = e.args.trim()
    const boxed = (await $.prompt.read()).text.trim()
    const draft = typed !== '' ? typed : boxed.startsWith('/polish') ? '' : boxed
    await note($, `/polish run, ${draft.length} chars from ${typed !== '' ? 'the command' : 'the box'}`)
    return { text: await polish($, draft, await pickModel($, model)) }
  })

  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) => arrange($, e, next))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!isEnabled) {
      $.ui.log('prompt-polish: button hidden, option off', { to: 'debug' })
      return next(e)
    }
    const saved = await read($, original)
    const busy = await read($, isBusy)
    const suggesting = await read($, isSuggesting)
    const contexting = await read($, isContexting)
    const current = await pickModel($, model)
    const { Box, Button, Select, Text } = $.ui.resolve(e)

    return (
      <Box gap={2} flexWrap="wrap">
        <Button
          key="polish"
          label={busy ? 'Improving…' : 'Improve'}
          hotkey="i"
          onPress={async () => {
            const { text } = await $.prompt.read()
            await note($, `button pressed, ${text.length} chars in the box`)
            $.ui.toast(await polish($, text, await pickModel($, model)))
          }}
        />
        {hasSuggest ? (
          <Button
            key="context"
            label={contexting ? "Improving…" : "Improve C"}
            hotkey="c"
            onPress={async () => {
              const { text } = await $.prompt.read()
              await note($, `context button pressed, ${text.length} chars in the box`)
              $.ui.toast(await polishWithReply($, text, await pickModel($, contextDefault)))
            }}
          />
        ) : null}
        {hasSuggest ? (
          <Button
            key="suggest"
            label={suggesting ? "Suggesting…" : "Suggest"}
            hotkey="s"
            onPress={async () => {
              await note($, "suggest button pressed")
              $.ui.toast(await suggest($, suggestModel))
            }}
          />
        ) : null}
        {saved !== null ? (
          <Button
            key="undo"
            label="Undo"
            hotkey="u"
            onPress={async () => {
              const back = await read($, original)
              if (back === null) {
                await note($, 'undo skipped, nothing saved')
                return
              }
              const filled = await $.prompt.fill({ text: back, mode: 'replace' })
              if (!filled.isFilled) {
                await note($, 'undo failed, the box could not be filled; the saved draft is kept')
                $.ui.toast('Could not restore the draft')
                return
              }
              await update($, original, () => null)
              await note($, 'undo, original draft restored')
            }}
          />
        ) : (
          <Text dimColor> </Text>
        )}
        {hasPicker ? (
          <Box flexShrink={0}>
            <Select
              key="model"
              options={MODELS.map(m => ({ value: m, label: m }))}
              value={current}
              onSelect={async (value: string) => {
                if (!MODELS.includes(value)) return
                await setPick($, value)
              }}
            />
          </Box>
        ) : null}
        {controls($, $.ui.resolve(e))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: MOD }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Select } = ui
    const chosen = await read($, chosenModel)
    const current = await pickModel($, model)
    const forContext = await pickModel($, contextDefault)
    const conversation = await $.session.model()
    const saved = await read($, original)
    const busy = await isWorking($)

    const body = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>Now</Text>
          <Text>{busy ? 'A rewrite is running' : 'Idle'}</Text>
          <Text>{`Improve and /polish use ${current}; Improve C uses ${forContext}; Suggest uses ${suggestModel}`}</Text>
          <Text dimColor>{`"current" means the conversation's model, now ${conversation}`}</Text>
          <Select
            key="session-model"
            label="Model for this session"
            options={['default', ...MODELS].map(m => ({ value: m, label: m }))}
            value={chosen ?? 'default'}
            onSelect={async (value: string) => {
              if (value !== 'default' && !MODELS.includes(value)) return
              await setPick($, value === 'default' ? null : value)
            }}
          />
          <Text>{`Rewrite style: ${style}`}</Text>
          <Text dimColor>{saved === null ? 'No draft saved for Undo' : `Undo can restore your last draft (${saved.length} characters)`}</Text>
        </Box>
        <Box flexDirection="column">
          <Text bold>Buttons</Text>
          <Text dimColor>Improve: rewrites the draft in the box. It does not send it.</Text>
          <Text dimColor>Improve C: improve with context, rewrites the draft using the last reply.</Text>
          <Text dimColor>Suggest: drafts a next prompt from the last reply.</Text>
          <Text dimColor>Undo: puts your draft back, until you send a prompt.</Text>
        </Box>
      </Box>
    )
    return detailsPane($, ui, body)
  })
}
