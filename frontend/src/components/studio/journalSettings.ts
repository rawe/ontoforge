/**
 * The journal settings form: its unsaved edits over the saved settings, the
 * change a save sends, and what it destroys. No React, no I/O — unit-tested
 * with `node --test`.
 */

import type { JournalSettings } from '../../api/types.ts'

/** The server's limit. */
const MAX_RETENTION_DAYS = 2_147_483_647

/** The unsaved edits; an absent field shows the saved value. */
export interface JournalSettingsDraft {
  enabled?: boolean
  /** The field's text. */
  retention?: string
}

/** What the form shows: the saved settings under the edits. */
export function shownSettings(saved: JournalSettings, draft: JournalSettingsDraft): Required<JournalSettingsDraft> {
  return {
    enabled: draft.enabled ?? saved.enabled,
    retention: draft.retention ?? (saved.retentionDays === null ? '' : String(saved.retentionDays)),
  }
}

/** The days a text means, null for none (empty), or why it means nothing. */
export function parseRetention(text: string): { days: number | null } | { problem: string } {
  const trimmed = text.trim()
  if (trimmed === '') return { days: null }
  const days = /^\d+$/.test(trimmed) ? Number(trimmed) : 0
  if (days < 1) return { problem: 'Enter a whole number of days from 1, or leave it empty' }
  if (days > MAX_RETENTION_DAYS) return { problem: `Enter at most ${MAX_RETENTION_DAYS}` }
  return { days }
}

/**
 * What a save sends: only what differs from the saved settings, so that it
 * never turns back what someone else changed meanwhile. Null when there is
 * nothing to save, or the retention is invalid.
 */
export function settingsChange(saved: JournalSettings, draft: JournalSettingsDraft): Partial<JournalSettings> | null {
  const { enabled, retention } = shownSettings(saved, draft)
  const parsed = parseRetention(retention)
  if ('problem' in parsed) return null
  const change = {
    ...(enabled === saved.enabled ? {} : { enabled }),
    ...(parsed.days === saved.retentionDays ? {} : { retentionDays: parsed.days }),
  }
  return Object.keys(change).length === 0 ? null : change
}

/** Whether a save would delete the journal: the form switches it off. */
export function deletesJournal(saved: JournalSettings, draft: JournalSettingsDraft): boolean {
  return saved.enabled && draft.enabled === false
}
