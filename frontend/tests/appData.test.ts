import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { JsonValue } from '../src/api/types.ts'
import {
  appDataSearch,
  formatJson,
  head,
  lastPageOffset,
  nameProblem,
  pagePosition,
  parseJson,
  previewValue,
  recordPath,
} from '../src/lib/appData.ts'
import {
  COLLAPSED,
  describeBranch,
  ENTRY_STEP,
  EXPANDED,
  fieldLabel,
  hasEntries,
  ROW_STEP,
  showMoreEntries,
  showMoreRows,
  toggle,
  treeRows,
  type TreeState,
} from '../src/components/appdata/treeRows.ts'

const AWKWARD = ['a/b', '100%', '%2F', 'a+b', 'with space', ' edge ', 'Müller & Söhne', '🚀', '#?=&', '...']

/* ----------------------------------- names ---------------------------------- */

test('names: any characters, counted in code points', () => {
  for (const name of [...AWKWARD, '\u0080']) assert.equal(nameProblem('Key', name), null, name)
  assert.equal(nameProblem('Collection', '🚀'.repeat(64)), null)
  assert.match(nameProblem('Collection', 'x'.repeat(65))!, /1 to 64/)
  assert.equal(nameProblem('Key', '🚀'.repeat(512)), null)
  assert.match(nameProblem('Key', 'x'.repeat(513))!, /1 to 512/)
  assert.match(nameProblem('Key', '')!, /1 to 512/)
})

test('names: no path steps, control characters or lone surrogates', () => {
  for (const name of ['.', '..', '\u0000', 'a\tb', 'a\u001f', '\u007f', '\ud83d', 'a\ude80']) {
    assert.notEqual(nameProblem('Collection', name), null, JSON.stringify(name))
    assert.notEqual(nameProblem('Key', name), null, JSON.stringify(name))
  }
})

/* --------------------------------- addresses -------------------------------- */

test('a record is one path segment per name, whatever the names hold', () => {
  assert.equal(recordPath('a/b', 'a+b'), 'a%2Fb/a%2Bb')
  for (const name of AWKWARD) {
    const { pathname } = new URL(`http://host/app-data/${recordPath(name, name)}`)
    assert.deepEqual(pathname.split('/').slice(2).map(decodeURIComponent), [name, name])
  }
})

test('the query string carries the selection exactly', () => {
  assert.equal(appDataSearch(), '')
  assert.equal(appDataSearch('my-app.mapping'), '?collection=my-app.mapping')
  for (const name of AWKWARD) {
    const params = new URLSearchParams(appDataSearch(name, name))
    assert.deepEqual([params.get('collection'), params.get('key')], [name, name])
  }
})

/* ---------------------------------- paging ---------------------------------- */

test('paging: the last page that holds an item, and the shown position', () => {
  assert.deepEqual([0, 1, 25, 26, 120].map(lastPageOffset), [0, 0, 0, 25, 100])
  const page = (offset: number, count: number) => ({ items: Array(count).fill(0), offset, limit: 25, total: 120 })
  assert.equal(pagePosition(page(25, 25)), '26–50 of 120')
  assert.equal(pagePosition(page(100, 20)), '101–120 of 120')
})

/* ---------------------------------- values ---------------------------------- */

test('previews: one line of JSON for every kind of value', () => {
  assert.equal(previewValue({ a: 1, b: [true, null, 'x'] }), '{"a": 1, "b": [true, null, "x"]}')
  assert.deepEqual([false, null, 0, '', {}, []].map((v) => previewValue(v as JsonValue)), [
    'false', 'null', '0', '""', '{}', '[]',
  ])
  assert.equal(previewValue('line\nbreak\u0000'), '"line\\nbreak\\u0000"')
  assert.equal(previewValue(JSON.parse('{"__proto__": 1}') as JsonValue), '{"__proto__": 1}')
})

test('previews: a large value is cut, and only its beginning is read', () => {
  const preview = previewValue('x'.repeat(1_000_000))
  assert.equal(preview.length, 121)
  assert.ok(preview.endsWith('…'))

  let read = 0
  const counting = new Proxy(Array<number>(100_000).fill(1), {
    get: (target, name) => {
      read++
      return Reflect.get(target, name) as unknown
    },
  })
  assert.equal(previewValue(counting).length, 121)
  assert.ok(read < 500)
})

test('cutting never splits an emoji', () => {
  assert.equal(head('ab🚀', 3), 'ab')
  assert.equal(head('ab🚀', 4), 'ab🚀')
})

test('JSON text: any value counts, empty and broken text do not', () => {
  for (const value of [null, false, 0, '', { a: [1] }, 'text']) {
    assert.deepEqual(parseJson(formatJson(value)), { value })
  }
  assert.deepEqual(parseJson(' \n'), { problem: 'Enter a JSON value' })
  for (const text of ['{', "{'a': 1}", 'undefined', '[1,]']) {
    assert.match((parseJson(text) as { problem: string }).problem, /^Invalid JSON: /)
  }
})

/* ----------------------------------- tree ----------------------------------- */

/** The rows as indented text, `+` closed and `-` open. */
function outline(value: JsonValue, state: TreeState): string[] {
  assert.ok(hasEntries(value))
  return treeRows(value, state).rows.map((row) => {
    const indent = '  '.repeat(row.depth)
    if (row.kind === 'more') return `${indent}… ${row.remaining}`
    return `${indent}${row.open === null ? '' : row.open ? '-' : '+'}${row.name}`
  })
}

const NESTED = { remote: { id: 'c91e', tags: ['x'] }, empty: {}, none: [], synced: true }

test('sizes of closed objects and lists', () => {
  assert.equal(describeBranch({ a: 1, b: 2 }), '{ 2 fields }')
  assert.equal(describeBranch({ a: 1 }), '{ 1 field }')
  assert.equal(describeBranch([1, 2]), '[ 2 items ]')
  assert.equal(describeBranch([1]), '[ 1 item ]')
  assert.equal(describeBranch({}), '{}')
  assert.equal(describeBranch([]), '[]')
})

test('only objects and lists with entries open', () => {
  assert.deepEqual([{ a: 1 }, [0]].map(hasEntries), [true, true])
  assert.deepEqual([{}, [], null, false, 0, '', 'text'].map((v) => hasEntries(v as JsonValue)), Array(7).fill(false))
})

test('the first level is visible, deeper ones open one by one or all at once', () => {
  assert.deepEqual(outline(NESTED, COLLAPSED), ['+remote', 'empty', 'none', 'synced'])
  const one = toggle(COLLAPSED, '/remote')
  assert.deepEqual(outline(NESTED, one), ['-remote', '  id', '  +tags', 'empty', 'none', 'synced'])
  assert.deepEqual(outline(NESTED, toggle(one, '/remote')), outline(NESTED, COLLAPSED))
  assert.deepEqual(outline(NESTED, EXPANDED), ['-remote', '  id', '  -tags', '    0', 'empty', 'none', 'synced'])
  assert.deepEqual(outline(NESTED, toggle(EXPANDED, '/remote/tags')).slice(0, 3), ['-remote', '  id', '  +tags'])
})

test('fields named like a path stay apart', () => {
  const value = { 'a/b': { x: 1 }, a: { b: { y: 1 } }, '': { z: 1 } }
  assert.deepEqual(outline(value, toggle(COLLAPSED, '/a~1b')), ['-a/b', '  x', '+a', '+""'])
  const paths = treeRows(value, EXPANDED).rows.map((row) => row.path)
  assert.equal(new Set(paths).size, paths.length)
})

test('field names are plain unless they need escaping', () => {
  assert.equal(fieldLabel('remote id'), 'remote id')
  assert.equal(fieldLabel(''), '""')
  assert.equal(fieldLabel('a\nb'), '"a\\nb"')
})

test('long lists show in steps, and "expand all" stays bounded', () => {
  const list = Array.from({ length: 50_000 }, (_, n) => ({ n, tags: [n, n] }))
  const value = { list, after: true }
  const opened = toggle(COLLAPSED, '/list')

  const first = treeRows(value, opened)
  assert.equal(first.rows.length, 1 + ENTRY_STEP + 1 + 1)
  assert.deepEqual(first.rows.at(-2), { kind: 'more', path: '/list', depth: 1, remaining: 50_000 - ENTRY_STEP })
  assert.equal(first.cut, false)
  assert.equal(treeRows(value, showMoreEntries(opened, '/list')).rows.length, 1 + 2 * ENTRY_STEP + 1 + 1)

  const all = treeRows(value, EXPANDED)
  assert.equal(all.rows.length, ROW_STEP)
  assert.equal(all.cut, true)
  assert.equal(treeRows(value, showMoreRows(EXPANDED)).rows.length, 1 + ENTRY_STEP * 5 + 1 + 1)
})
