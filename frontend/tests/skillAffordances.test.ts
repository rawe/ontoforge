import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  AFFORDANCES, affordanceLabel, agentAffordances, missingAffordances,
} from '../src/components/studio/skills/affordances.ts'
import { draftOf, sameDraft, toInput } from '../src/components/studio/assistants/agentDraft.ts'

test('the vocabulary reads by tool family and writes by the operations of write access', () => {
  assert.deepEqual(AFFORDANCES.map((a) => a.key), [
    'entities', 'documents', 'search', 'query', 'savedQueries', 'searchProfiles', 'stage', 'commit', 'write',
  ])
  assert.equal(affordanceLabel('savedQueries'), 'Saved queries')
})

test('an agent with every tool has every read affordance but search profiles, and never a write one', () => {
  assert.deepEqual([...agentAffordances(null)].sort(), ['documents', 'entities', 'query', 'savedQueries', 'search'])
})

test('an agent has a family only with all its core tools', () => {
  assert.equal(agentAffordances(['list_entities', 'get_entity']).has('entities'), false)
  assert.equal(agentAffordances(['list_entities', 'get_entity', 'get_neighbors']).has('entities'), true)
  assert.equal(agentAffordances(['list_saved_queries', 'run_saved_query']).has('savedQueries'), true)
})

test('what a skill lacks for an agent', () => {
  const affordances = agentAffordances(['execute_query'])
  assert.deepEqual(missingAffordances(['query'], affordances), [])
  assert.deepEqual(missingAffordances(['entities', 'stage'], affordances), ['entities', 'stage'])
  assert.deepEqual(missingAffordances([], affordances), [])
})

test('a new agent starts with no skill; a saved one keeps its allowlist or every skill', () => {
  const fresh = draftOf(null)
  assert.equal(fresh.allSkills, false)
  assert.deepEqual(toInput({ ...fresh, name: 'A' }).skills, [])
  const every = draftOf({ key: 'a', name: 'A', description: null, systemPrompt: null, tools: null, skills: null })
  assert.equal(every.allSkills, true)
  assert.equal(toInput(every).skills, null)
  const some = draftOf({ key: 'a', name: 'A', description: null, systemPrompt: null, tools: null, skills: ['x', 'y'] })
  assert.deepEqual(toInput(some).skills, ['x', 'y'])
  assert.equal(sameDraft(some, { ...some, skills: ['y', 'x'] }), true)
  assert.equal(sameDraft(some, { ...some, skills: ['x'] }), false)
})
