import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { JournalSettings } from '../src/api/types.ts'
import {
  deletesJournal,
  parseRetention,
  settingsChange,
  shownSettings,
} from '../src/components/studio/journalSettings.ts'

const ON: JournalSettings = { enabled: true, retentionDays: 30 }
const OFF: JournalSettings = { enabled: false, retentionDays: null }

test('the form shows the saved settings under the unsaved edits', () => {
  assert.deepEqual(shownSettings(ON, {}), { enabled: true, retention: '30' })
  assert.deepEqual(shownSettings(OFF, {}), { enabled: false, retention: '' })
  assert.deepEqual(shownSettings(ON, { enabled: false, retention: '' }), { enabled: false, retention: '' })
})

test('retention: whole days from 1, empty for none', () => {
  assert.deepEqual(parseRetention('1'), { days: 1 })
  assert.deepEqual(parseRetention(' 90 '), { days: 90 })
  assert.deepEqual(parseRetention('  '), { days: null })
  for (const text of ['0', '-1', '1.5', '1,5', '1e3', 'ten', '99999999999']) {
    assert.ok('problem' in parseRetention(text), text)
  }
})

test('a save sends only what changed, an empty retention as null', () => {
  assert.deepEqual(settingsChange(ON, { enabled: false }), { enabled: false })
  assert.deepEqual(settingsChange(ON, { retention: '' }), { retentionDays: null })
  assert.deepEqual(settingsChange(OFF, { enabled: true, retention: '7' }), { enabled: true, retentionDays: 7 })
})

test('nothing to save: no edit, an edit taken back, or an invalid retention', () => {
  assert.equal(settingsChange(ON, {}), null)
  assert.equal(settingsChange(ON, { enabled: true, retention: '30' }), null)
  assert.equal(settingsChange(ON, { enabled: false, retention: '0' }), null)
})

test('the warning shows only while an enabled journal would be switched off', () => {
  assert.equal(deletesJournal(ON, { enabled: false }), true)
  assert.equal(deletesJournal(ON, {}), false)
  assert.equal(deletesJournal(ON, { retention: '1' }), false)
  assert.equal(deletesJournal(OFF, { enabled: false }), false)
  assert.equal(deletesJournal(OFF, { enabled: true }), false)
})
