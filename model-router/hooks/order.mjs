// Ordering of the mod lines above the prompt. Pure, so node can test it.
// The same file is in every mod: a mod is installed as one folder.

export const DEFAULT = ['change-review', 'prompt-polish', 'usage-glance', 'model-router']

// The saved names, or null when the text is not a list of names.
export function parseOrder(text) {
  try {
    const value = JSON.parse(text)
    return Array.isArray(value) && value.every(v => typeof v === 'string') ? value : null
  } catch {
    return null
  }
}

// The saved names once each, then the mods the file does not name.
export function fullOrder(saved) {
  return [...new Set([...saved, ...DEFAULT])]
}

// The order with `name` swapped with the next visible line in `dir` (-1 up, 1 down).
export function moved(order, name, dir, visible) {
  const from = order.indexOf(name)
  if (from < 0) return order
  for (let to = from + dir; to >= 0 && to < order.length; to += dir) {
    if (!visible.includes(order[to])) continue
    const next = [...order]
    next[from] = order[to]
    next[to] = name
    return next
  }
  return order
}

// Rows of other plugins first, as given, then the four mods in the saved order.
export function sortRows(rows, order) {
  const rank = row => (DEFAULT.includes(row.plugin) ? order.indexOf(row.plugin) : -1)
  return [...rows].sort((a, b) => rank(a) - rank(b))
}

// One row for each setting the manifest declares, holding the value in use. A
// saved choice the manifest no longer offers falls back to the default.
export function rowsFor(fields, values) {
  return Object.entries(fields ?? {}).map(([key, field]) => {
    const kind = field.type === 'boolean' || field.type === 'number' ? field.type : field.options ? 'choice' : 'text'
    const saved = values[key]
    const isOffered = saved !== undefined && (!field.options || field.options.includes(saved))
    return { key, label: field.title ?? key, description: field.description, options: field.options, kind, value: isOffered ? saved : field.default }
  })
}
