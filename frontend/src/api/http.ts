/**
 * Fetch wrapper + query-string builders for the OntoForge server.
 *
 * Every error answers in one envelope: `{"error": {"code", "message",
 * "details"?}}`. Anything else is reported as a bare `HTTP_ERROR`.
 * 204 responses resolve to `undefined`. A 401 means the session ended: the
 * handler set with `onUnauthenticated` hears of it (the sign-in screen).
 */

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: Record<string, unknown> | undefined

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }

  /** Per-field validation errors (`details.fields`), if present. */
  get fieldErrors(): Record<string, string> | undefined {
    const fields = this.details?.fields
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      return fields as Record<string, string>
    }
    return undefined
  }

  /** Lenses affected by a `CASCADE_REQUIRED` conflict, if present. */
  get affectedLenses(): string[] | undefined {
    const affected = this.details?.affectedLenses
    return Array.isArray(affected) ? (affected as string[]) : undefined
  }

  /** The identity an `IDENTITY_TAKEN` conflict names, and the identity
   * properties it is built from; null for any other error. */
  get identityTaken(): { identity: string; properties: string[] } | null {
    if (this.details?.code !== 'IDENTITY_TAKEN') return null
    const properties = Array.isArray(this.details.properties) ? (this.details.properties as string[]) : []
    return { identity: String(this.details.identity ?? ''), properties }
  }

  /** An `IDENTITY_TAKEN` conflict as field errors, one per identity
   * property, so a form shows it inline; undefined for any other error. */
  get identityTakenFields(): Record<string, string> | undefined {
    const taken = this.identityTaken
    if (taken === null) return undefined
    const message = `Another entity of this type already has the identity '${taken.identity}'`
    return Object.fromEntries(taken.properties.map((key) => [key, message]))
  }

  /** A `PAIR_TAKEN` conflict: the pair is already linked by a relation of
   * this one-per-pair type. */
  get pairTaken(): boolean {
    return this.details?.code === 'PAIR_TAKEN'
  }

  /** An `APP_DATA_NOT_FOUND` answer: the app data record does not exist. */
  get appDataMissing(): boolean {
    return this.details?.code === 'APP_DATA_NOT_FOUND'
  }

  /** A `JOURNAL_OFF` conflict: the ontology keeps no journal. */
  get journalOff(): boolean {
    return this.details?.code === 'JOURNAL_OFF'
  }

  /** Search indices affected by a `CASCADE_REQUIRED` conflict, if present. */
  get affectedIndices(): string[] | undefined {
    const affected = this.details?.affectedIndices
    return Array.isArray(affected) ? (affected as string[]) : undefined
  }
}

let unauthenticated: (() => void) | null = null

/** Called whenever a response answers 401; the app shows its sign-in screen. */
export function onUnauthenticated(handler: () => void) {
  unauthenticated = handler
}

export async function parseError(res: Response): Promise<ApiError> {
  if (res.status === 401) unauthenticated?.()
  let body: unknown
  try {
    body = await res.json()
  } catch {
    return new ApiError(res.status, 'HTTP_ERROR', `${res.status} ${res.statusText}`)
  }
  if (body && typeof body === 'object') {
    const envelope = (body as { error?: unknown }).error
    if (envelope && typeof envelope === 'object') {
      const e = envelope as {
        code?: string
        message?: string
        details?: Record<string, unknown>
      }
      return new ApiError(
        res.status,
        e.code ?? 'HTTP_ERROR',
        e.message ?? `${res.status} ${res.statusText}`,
        e.details,
      )
    }
  }
  return new ApiError(res.status, 'HTTP_ERROR', `${res.status} ${res.statusText}`)
}

export async function request<T>(
  path: string,
  init?: Omit<RequestInit, 'body'> & { body?: unknown },
): Promise<T> {
  const { body, headers, ...rest } = init ?? {}
  const res = await fetch(path, {
    ...rest,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) throw await parseError(res)
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/* ------------------------------ query strings ------------------------------ */

/** The server's filter operator suffixes; equality has none. */
export type FilterOp = 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'exists' | 'missing'

/**
 * Filter conditions, keyed by property — or by relation type with a direction
 * marker (`relationTypeKey:out`). A bare value means equality; use
 * `{op, value}` for operator filters — serialized as `filter.{key}__{op}`.
 * `exists` and `missing` take `true` or `false` as their value.
 */
export type FilterMap = Record<
  string,
  string | number | boolean | { op: FilterOp; value: string | number | boolean }
>

export type QueryParamValue =
  | string
  | number
  | boolean
  | readonly (string | number)[]
  | FilterMap
  | undefined
  | null

/**
 * Build a query string. Conventions:
 * - arrays are serialized as repeated params (e.g. `fields=a&fields=b`)
 * - a `filter` object becomes `filter.{key}` / `filter.{key}__{op}` params
 * - `undefined` / `null` values are skipped
 * - returns `""` or a string starting with `?`
 */
export function buildQuery(params?: object): string {
  if (!params) return ''
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params) as [string, QueryParamValue][]) {
    if (value === undefined || value === null) continue
    if (key === 'filter' && typeof value === 'object' && !Array.isArray(value)) {
      for (const [prop, cond] of Object.entries(value as FilterMap)) {
        if (cond === undefined || cond === null) continue
        if (typeof cond === 'object') {
          search.append(`filter.${prop}__${cond.op}`, String(cond.value))
        } else {
          search.append(`filter.${prop}`, String(cond))
        }
      }
    } else if (Array.isArray(value)) {
      for (const item of value) search.append(key, String(item))
    } else {
      search.append(key, String(value))
    }
  }
  const qs = search.toString()
  return qs === '' ? '' : `?${qs}`
}
