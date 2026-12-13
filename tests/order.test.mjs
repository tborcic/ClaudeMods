// Run with: node --test tests/order.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { DEFAULT, fullOrder, moved, parseOrder, rowsFor, sortRows } from '../change-review/hooks/order.mjs'

const all = [...DEFAULT]

test('default order', () => {
  assert.deepEqual(all, ['change-review', 'prompt-polish', 'usage-glance', 'model-router'])
})

test('a damaged file is told apart from a good one', () => {
  for (const text of ['', '{', '{"a":1}', '[1,2]', '"x"']) assert.equal(parseOrder(text), null, text)
  assert.deepEqual(parseOrder('["model-router"]\n'), ['model-router'])
})

test('unknown names are kept, missing mods follow in default order', () => {
  assert.deepEqual(fullOrder(['model-router', 'other', 'model-router']), [
    'model-router', 'other', 'change-review', 'prompt-polish', 'usage-glance',
  ])
})

test('a move swaps with the next visible line', () => {
  assert.deepEqual(moved(all, 'usage-glance', -1, all), [
    'change-review', 'usage-glance', 'prompt-polish', 'model-router',
  ])
  const visible = all.filter(m => m !== 'prompt-polish')
  assert.deepEqual(moved(all, 'usage-glance', -1, visible), [
    'usage-glance', 'prompt-polish', 'change-review', 'model-router',
  ])
})

test('a move past either end does nothing', () => {
  assert.deepEqual(moved(all, 'change-review', -1, all), all)
  assert.deepEqual(moved(all, 'model-router', 1, all), all)
})

test('rows of other plugins stay above the four', () => {
  const rows = ['model-router', 'someone', 'change-review'].map(plugin => ({ plugin }))
  assert.deepEqual(sortRows(rows, all).map(r => r.plugin), ['someone', 'change-review', 'model-router'])
})

test('every mod carries the same two files', () => {
  for (const file of ['order.mjs', 'bar.tsx']) {
    const read = mod => readFileSync(new URL(`../${mod}/hooks/${file}`, import.meta.url), 'utf8')
    for (const mod of all) assert.equal(read(mod), read('change-review'), `${mod}/${file}`)
  }
})

test('every setting has a default, and a picker offers it', () => {
  for (const mod of all) {
    const manifest = JSON.parse(readFileSync(new URL(`../${mod}/.claude-plugin/plugin.json`, import.meta.url), 'utf8'))
    for (const [name, field] of Object.entries(manifest.userConfig)) {
      assert.notEqual(field.default, undefined, `${mod}.${name}`)
      if (field.options) assert.ok(field.options.includes(field.default), `${mod}.${name}`)
    }
  }
})

test('settings rows come from the manifest, with saved values over defaults', () => {
  const fields = {
    on: { type: 'boolean', title: 'Show it', description: 'Shows it.', default: true },
    model: { type: 'string', title: 'Model', options: ['haiku', 'opus'], default: 'haiku' },
    skip: { type: 'string', default: 'a,b' },
    max: { type: 'number', default: 3 },
  }
  assert.deepEqual(rowsFor(fields, { on: false, model: 'gone' }), [
    { key: 'on', label: 'Show it', description: 'Shows it.', options: undefined, kind: 'boolean', value: false },
    { key: 'model', label: 'Model', description: undefined, options: ['haiku', 'opus'], kind: 'choice', value: 'haiku' },
    { key: 'skip', label: 'skip', description: undefined, options: undefined, kind: 'text', value: 'a,b' },
    { key: 'max', label: 'max', description: undefined, options: undefined, kind: 'number', value: 3 },
  ])
  assert.deepEqual(rowsFor(undefined, {}), [])
})
