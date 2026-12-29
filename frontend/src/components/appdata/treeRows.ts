/**
 * The tree view of a JSON value as a flat list of rows — pure, unit-tested
 * with `node --test`. Only what is open is walked, and both the entries shown
 * per object or list and the rows in total are capped, so that a list of tens
 * of thousands of elements, or "Expand all" on it, stays responsive.
 */

import type { JsonValue } from '../../api/types.ts'

type Branch = JsonValue[] | { [key: string]: JsonValue }

/** Entries of one object or list shown at first, and added by its "Show more". */
export const ENTRY_STEP = 200
/** Rows shown at first, and added by the "Show more" below the whole tree. */
export const ROW_STEP = 1000

export interface TreeState {
  /** Whether nested objects and lists are open, unless toggled. */
  allOpen: boolean
  /** Paths standing against `allOpen`. */
  toggled: ReadonlySet<string>
  /** Entries shown, by the path of an object or list, where more than `ENTRY_STEP`. */
  entryLimits: ReadonlyMap<string, number>
  rowLimit: number
}

/** Every nested object and list closed; the first level is always visible. */
export const COLLAPSED: TreeState = {
  allOpen: false,
  toggled: new Set(),
  entryLimits: new Map(),
  rowLimit: ROW_STEP,
}
export const EXPANDED: TreeState = { ...COLLAPSED, allOpen: true }

export type TreeRow =
  | {
      kind: 'entry'
      path: string
      depth: number
      name: string
      value: JsonValue
      /** Null when there is nothing to open: a scalar, an empty object or list. */
      open: boolean | null
    }
  /** Stands for the entries of `path` that are not shown yet. */
  | { kind: 'more'; path: string; depth: number; remaining: number }

const isBranch = (value: JsonValue): value is Branch => value !== null && typeof value === 'object'

function entryCount(value: Branch): number {
  return Array.isArray(value) ? value.length : Object.keys(value).length
}

/** Whether the value opens into entries. */
export function hasEntries(value: JsonValue): value is Branch {
  return isBranch(value) && entryCount(value) > 0
}

/** A closed object or list in one line: `{ 12 fields }`, `[ 48 items ]`; empty ones as `{}` and `[]`. */
export function describeBranch(value: Branch): string {
  const count = entryCount(value)
  if (Array.isArray(value)) return count === 0 ? '[]' : `[ ${count} ${count === 1 ? 'item' : 'items'} ]`
  return count === 0 ? '{}' : `{ ${count} ${count === 1 ? 'field' : 'fields'} }`
}

/** A field name as shown: plain, or quoted like JSON where it is empty or needs escaping. */
export function fieldLabel(name: string): string {
  const quoted = JSON.stringify(name)
  return name === '' || quoted.length !== name.length + 2 ? quoted : name
}

/** The visible rows below the root, and whether the row limit cut them off. */
export function treeRows(root: Branch, state: TreeState): { rows: TreeRow[]; cut: boolean } {
  const rows: TreeRow[] = []
  /** False once the row limit is reached. */
  const walk = (branch: Branch, branchPath: string, depth: number): boolean => {
    const names = Array.isArray(branch) ? null : Object.keys(branch)
    const count = names?.length ?? entryCount(branch)
    const shown = Math.min(count, state.entryLimits.get(branchPath) ?? ENTRY_STEP)
    for (let i = 0; i < shown; i++) {
      if (rows.length >= state.rowLimit) return false
      const name = names === null ? String(i) : names[i]
      const value = Array.isArray(branch) ? branch[i] : branch[name]
      // Escaped like a JSON pointer, so that two paths never meet.
      const path = `${branchPath}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`
      const open = hasEntries(value) ? state.toggled.has(path) !== state.allOpen : null
      rows.push({ kind: 'entry', path, depth, name: names === null ? name : fieldLabel(name), value, open })
      if (open === true && !walk(value as Branch, path, depth + 1)) return false
    }
    if (shown < count) rows.push({ kind: 'more', path: branchPath, depth, remaining: count - shown })
    return true
  }
  const complete = walk(root, '', 0)
  return { rows, cut: !complete }
}

export function toggle(state: TreeState, path: string): TreeState {
  const toggled = new Set(state.toggled)
  if (!toggled.delete(path)) toggled.add(path)
  return { ...state, toggled }
}

export function showMoreEntries(state: TreeState, path: string): TreeState {
  const entryLimits = new Map(state.entryLimits)
  entryLimits.set(path, (entryLimits.get(path) ?? ENTRY_STEP) + ENTRY_STEP)
  return { ...state, entryLimits }
}

export function showMoreRows(state: TreeState): TreeState {
  return { ...state, rowLimit: state.rowLimit + ROW_STEP }
}
