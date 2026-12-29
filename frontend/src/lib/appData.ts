/**
 * App data on the client — pure, unit-tested with `node --test`: which names
 * the server takes, how a record is addressed, and how a value is shortened
 * and read from text.
 */

import type { JsonValue, ListResponse } from '../api/types.ts'

export const APP_DATA_PAGE_SIZE = 25

/* ----------------------------------- names ---------------------------------- */

const MAX_LENGTH = { Collection: 64, Key: 512 }

// Control characters and lone surrogates.
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f\p{Cs}]/u

/**
 * What is wrong with a collection or key, null when nothing is: the server's
 * rule. The client needs it too: a browser resolves `.` and `..` in a URL
 * path, so a request for such a name would reach another address.
 */
export function nameProblem(what: 'Collection' | 'Key', name: string): string | null {
  const max = MAX_LENGTH[what]
  const length = [...name].length // code points
  if (length < 1 || length > max) return `${what} must have 1 to ${max} characters`
  if (name === '.' || name === '..') return `${what} must not be '.' or '..'`
  if (FORBIDDEN.test(name)) return `${what} must not contain control characters or lone surrogates`
  return null
}

/* --------------------------------- addresses -------------------------------- */

/** The REST path of a record below `…/app-data`; both names one segment each. */
export function recordPath(collection: string, key: string): string {
  return `${encodeURIComponent(collection)}/${encodeURIComponent(key)}`
}

/** The page's query string for a selection; empty when nothing is selected. */
export function appDataSearch(collection?: string, key?: string): string {
  if (collection === undefined) return ''
  return `?${new URLSearchParams(key === undefined ? { collection } : { collection, key })}`
}

/* ---------------------------------- paging ---------------------------------- */

/** Offset of the last page that still holds an item. */
export function lastPageOffset(total: number): number {
  return Math.floor(Math.max(0, total - 1) / APP_DATA_PAGE_SIZE) * APP_DATA_PAGE_SIZE
}

/** `26–50 of 120` */
export function pagePosition({ items, offset, total }: ListResponse<unknown>): string {
  return `${offset + 1}–${offset + items.length} of ${total}`
}

/* ---------------------------------- values ---------------------------------- */

/** The first `max` characters, never cut within a surrogate pair. */
export function head(text: string, max: number): string {
  if (text.length <= max) return text
  const code = text.charCodeAt(max - 1)
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max)
}

/** The value as one line of JSON, cut at `max`; it reads no more of a large value than it shows. */
export function previewValue(value: JsonValue, max = 120): string {
  let text = ''
  const write = (v: JsonValue) => {
    if (typeof v === 'string') text += JSON.stringify(head(v, max))
    else if (v === null || typeof v !== 'object') text += JSON.stringify(v)
    else if (Array.isArray(v)) {
      text += '['
      for (let i = 0; i < v.length && text.length <= max; i++) {
        if (i > 0) text += ', '
        write(v[i])
      }
      text += ']'
    } else {
      text += '{'
      const names = Object.keys(v)
      for (let i = 0; i < names.length && text.length <= max; i++) {
        if (i > 0) text += ', '
        text += `${JSON.stringify(head(names[i], max))}: `
        write(v[names[i]])
      }
      text += '}'
    }
  }
  write(value)
  return text.length > max ? `${head(text, max)}…` : text
}

export function formatJson(value: JsonValue): string {
  return JSON.stringify(value, null, 2)
}

/** The value a text holds, or why it holds none. Any JSON value counts, `null` too. */
export function parseJson(text: string): { value: JsonValue } | { problem: string } {
  if (text.trim() === '') return { problem: 'Enter a JSON value' }
  try {
    return { value: JSON.parse(text) as JsonValue }
  } catch (err) {
    return { problem: `Invalid JSON: ${(err as Error).message}` }
  }
}
