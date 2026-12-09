import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

const original = atom({ plugin: 'prompt-polish', key: 'original' } as const, null)
const isBusy = atom({ plugin: 'prompt-polish', key: 'isBusy' } as const, false)

const SYSTEM = [
  "Rewrite the user's rough draft prompt into a clear, well-structured prompt for a coding assistant.",
  'Keep their intent and every detail they gave. Do not add requirements, files or names they did not mention.',
  'Fix wording, order the steps, and say what done looks like only if the draft implies it.',
  'Answer with the rewritten prompt alone, no preface, no quotes, no commentary.',
].join(' ')

// Declared at the top of the file: the engine only lets `$` be passed to a
// function declared here (or imported), not to one inside `register`.
async function polish($: any, draft: string, model: string): Promise<string> {
  if (draft.trim() === '') {
    $.ui.log('prompt-polish: skipped, draft is empty', { to: 'debug' })
    return 'Type a prompt first'
  }
  if (await read($, isBusy)) {
    $.ui.log('prompt-polish: skipped, a rewrite is already running', { to: 'debug' })
    return 'Already improving'
  }
  await update($, isBusy, () => true)
  $.ui.log(`prompt-polish: start, ${draft.length} chars, model ${model}`, { to: 'debug' })
  try {
    const r = await $.model.complete({ model, system: SYSTEM, prompt: draft, maxTokens: 2048 })
    if (!r.isAnswered || r.text.trim() === '') {
      $.ui.log(`prompt-polish: failed, ${r.isAnswered ? 'empty reply' : String(r.reason)}`, { to: 'debug' })
      return 'Could not improve the prompt'
    }
    const filled = await $.prompt.fill({ text: r.text.trim(), mode: 'replace' })
    if (!filled.isFilled) {
      $.ui.log('prompt-polish: failed, the box could not be filled', { to: 'debug' })
      return 'Could not fill the prompt box'
    }
    await update($, original, () => draft)
    $.ui.log(`prompt-polish: done, ${r.text.length} chars`, { to: 'debug' })
    return 'Prompt improved: review it, then send'
  } catch (err) {
    $.ui.log(`prompt-polish: failed: ${String(err)}`, { to: 'debug' })
    return 'Could not improve the prompt'
  } finally {
    await update($, isBusy, () => false)
  }
}

export const register: Register = (on, options) => {
  const model = String(options.model ?? 'sonnet')

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'polish',
      description: 'Rewrite the text after it into a clearer prompt and put it in the prompt box',
    })
    return next(e)
  })

  // Once a prompt is sent, the saved draft is stale: drop it so Undo goes away.
  on('prompt.submit', async ($, e, next) => {
    if ((await read($, original)) !== null) {
      await update($, original, () => null)
      $.ui.log('prompt-polish: undo cleared, a prompt was sent', { to: 'debug' })
    }
    return next(e)
  })

  on('command.run', { command: 'polish' }, async $ => {
    $.ui.log('prompt-polish: /polish run', { to: 'debug' })
    const { text } = await $.prompt.read()
    return { text: await polish($, text, model) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (options.enabled === false) {
      $.ui.log('prompt-polish: button hidden, option off', { to: 'debug' })
      return next(e)
    }
    const saved = await read($, original)
    const busy = await read($, isBusy)
    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Button
          key="polish"
          label={busy ? 'Improving…' : 'Improve prompt'}
          hotkey="i"
          onPress={async () => {
            const { text } = await $.prompt.read()
            $.ui.toast(await polish($, text, model))
          }}
        />
        {saved !== null ? (
          <Button
            key="undo"
            label=" Undo"
            hotkey="u"
            onPress={async () => {
              const back = await read($, original)
              if (back === null) return
              await $.prompt.fill({ text: back, mode: 'replace' })
              await update($, original, () => null)
              $.ui.log('prompt-polish: undo, original draft restored', { to: 'debug' })
            }}
          />
        ) : (
          <Text dimColor> </Text>
        )}
      </Box>
    )
  })
}
