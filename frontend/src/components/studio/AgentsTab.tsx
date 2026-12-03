import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle, Sparkles, Undo2 } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { useFeatures } from '@/api/hooks'
import * as model from '@/api/model'
import { getAgentSchema } from '@/api/runtime'
import { qk } from '@/api/queryKeys'
import { AGENT_TOOL_NAMES, type Agent, type Lens, type RuntimeSkill } from '@/api/types'
import { AiChangedMark, useAssistantPanel, useDraftFill, type DraftTarget } from '@/assistants'
import { AgentChat } from '@/components/assistants/agents/AgentChat'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toDiffValue } from '@/lib/valueDiff'
import { agentFields, draftOf, hasNoTools, sameDraft, toInput, toolChoiceValid, withAgentFields, withKey, withName, type AgentDraft } from './assistants/agentDraft'
import { AssistantActionBar } from './assistants/AssistantActionBar'
import { AssistantCard } from './assistants/AssistantCard'
import { AssistantDefaultPage, AssistantEditorPage } from './assistants/AssistantEditorPage'
import { AssistantIdentitySection } from './assistants/AssistantIdentitySection'
import { AssistantList, AssistantLoadError, AssistantLoading, AssistantNotFound } from './assistants/AssistantList'
import { AssistantTestPanel } from './assistants/AssistantTestPanel'
import {
  ASSISTANT_DEFAULT, ASSISTANT_NEW, assistantErrorLines, assistantKeyError, assistantStatus,
} from './assistants/assistantModel'
import { useAssistantLeaveGuard } from './assistants/useAssistantLeaveGuard'
import { invalidateModeling, isValidLensResourceKey } from './lib'
import { affordanceLabel, agentAffordances, missingAffordances } from './skills/affordances'

const TAB = 'agents'
const PARAM = 'agent'

/**
 * Lens detail → Agents: the lens's agents (list, with the built-in Default),
 * the editor of one (`?agent=<key>`, `?agent=_new` for a draft,
 * `?agent=_default` for the Default's read-only page) and its test chat.
 */
export function AgentsTab({ ontologyKey, lens }: { ontologyKey: string; lens: Lens }) {
  const features = useFeatures().data
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedKey = searchParams.get(PARAM)
  const queryClient = useQueryClient()
  // Each save remounts the editor and its test chat: agents carry no `updatedAt`.
  const [saves, setSaves] = useState(0)

  // NOTE: modeling agent routes are key-addressed, unlike the other
  // /api/ontologies/{key}/model/lenses/{id}/... routes.
  const listKey = qk.model(ontologyKey, 'lenses', lens.key, 'assistants', 'agents')
  const agents = useQuery({
    queryKey: listKey,
    queryFn: () => model.listAgents(ontologyKey, lens.key),
  })

  const select = (key: string | null) =>
    setSearchParams(key === null ? { tab: TAB } : { tab: TAB, [PARAM]: key }, { replace: true })

  if (agents.isPending) return <AssistantLoading />
  if (agents.error || !agents.data) {
    return <AssistantLoadError kind="agents" error={agents.error} onReload={() => void agents.refetch()} />
  }

  const aiEnabled = features?.ai !== false
  if (selectedKey === ASSISTANT_DEFAULT) {
    return (
      <AssistantDefaultPage
        kind="agents"
        onBack={() => select(null)}
        onNew={() => select(ASSISTANT_NEW)}
        test={
          <AssistantTestPanel kind="agents" aiEnabled={aiEnabled} hint="Ask the built-in default and watch its tool calls and the entities it meets.">
            {(actions) => (
              <AgentChat
                ontologyKey={ontologyKey}
                lensKey={lens.key}
                agentKey={ASSISTANT_DEFAULT}
                name="Default"
                description={null}
                blockedReason={null}
                remember={false}
                actions={actions}
              />
            )}
          </AssistantTestPanel>
        }
      />
    )
  }

  // The saved agent goes into the list before the page remounts on it; the refetch follows.
  const onSaved = (saved: Agent) => {
    queryClient.setQueryData<Agent[]>(listKey, (list = []) =>
      list.some((a) => a.key === saved.key) ? list.map((a) => (a.key === saved.key ? saved : a)) : [...list, saved])
    setSaves((n) => n + 1)
    invalidateModeling(queryClient)
  }
  const common = {
    ontologyKey, lensKey: lens.key, aiEnabled, existingKeys: agents.data.map((a) => a.key), onClose: () => select(null),
  }
  if (selectedKey === ASSISTANT_NEW) {
    return <AgentPage key={ASSISTANT_NEW} {...common} agent={null} onSaved={(saved) => { onSaved(saved); select(saved.key) }} />
  }
  if (selectedKey !== null) {
    const agent = agents.data.find((a) => a.key === selectedKey)
    if (agent === undefined) return <AssistantNotFound kind="agents" assistantKey={selectedKey} onBack={() => select(null)} />
    return (
      <AgentPage
        key={`${agent.key}:${saves}`}
        {...common}
        agent={agent}
        onSaved={onSaved}
        onDeleted={() => {
          queryClient.setQueryData<Agent[]>(listKey, (list) => list?.filter((a) => a.key !== agent.key))
          invalidateModeling(queryClient)
          select(null)
        }}
      />
    )
  }

  return (
    <AssistantList
      kind="agents"
      count={agents.data.length}
      emptyText="Create one to give the AI assistant a persona, a system prompt and a restricted tool set, save it and test it here."
      onNew={() => select(ASSISTANT_NEW)}
      onOpenDefault={() => select(ASSISTANT_DEFAULT)}
    >
      {agents.data.map((agent) => (
        <AssistantCard
          key={agent.key}
          name={agent.name}
          assistantKey={agent.key}
          badges={<Badge variant="secondary" className="text-[10px]">{agent.tools == null ? 'All tools' : `${agent.tools.length} tools`}</Badge>}
          description={agent.description}
          onOpen={() => select(agent.key)}
        />
      ))}
    </AssistantList>
  )
}

/** An agent's tools as its AI mark shows them: null is every tool. */
const toolsValue = (tools: unknown) => (tools === null ? 'All tools' : toDiffValue(tools))

interface AgentPageProps {
  ontologyKey: string
  lensKey: string
  aiEnabled: boolean
  existingKeys: string[]
  /** The saved agent; null for a new one. */
  agent: Agent | null
  onSaved: (agent: Agent) => void
  onDeleted?: () => void
  onClose: () => void
}

/**
 * Draft + Save editor of one agent with its test chat. Remount it (React
 * `key`) to re-seed the draft from a newer saved version. "Ask AI" opens
 * the assistant panel on it; the Studio helper's draft cards fill the
 * draft (`useDraftFill`), marked until the person edits a field, and
 * "Undo AI edit" takes back what is still marked. Only Save stores.
 */
function AgentPage({ ontologyKey, lensKey, aiEnabled, existingKeys, agent, onSaved, onDeleted, onClose }: AgentPageProps) {
  const isNew = agent === null
  const baseline = useMemo(() => draftOf(agent), [agent])
  // The draft's target, and the focus "Ask AI" opens the panel on.
  const target = useMemo<DraftTarget>(() => ({ kind: 'agent', lens: lensKey, agent: agent?.key ?? null }), [lensKey, agent])
  const [busy, setBusy] = useState(false)
  const { draft, change, reset, undo, marks, canUndo } = useDraftFill({
    initial: baseline,
    ontologyKey,
    target,
    busy,
    fieldsOf: agentFields,
    withFields: withAgentFields,
    onFill: () => setSaveErrors([]),
  })
  const key = draft.key
  const panel = useAssistantPanel()
  const [saveErrors, setSaveErrors] = useState<string[]>([])
  const [failed, setFailed] = useState<'save' | 'delete'>('save')

  const dirty = !sameDraft(draft, baseline)
  const keyValid = !isNew || (isValidLensResourceKey(key) && assistantKeyError(key, existingKeys, 'Agent') === undefined)
  const valid = draft.name.trim() !== '' && toolChoiceValid(draft, baseline) && keyValid
  const canSave = (dirty || isNew) && valid && !busy
  const blockedReason = isNew ? 'Save this agent to test it.'
    : dirty ? 'Unsaved changes. Save them to test; questions use the saved configuration.'
      : null
  const title = draft.name.trim() || agent?.name || 'New agent'
  const { leave, dialog } = useAssistantLeaveGuard(dirty, title)

  const edit = (next: (draft: AgentDraft) => Partial<AgentDraft>) => {
    change((d) => ({ ...d, ...next(d) }))
    setSaveErrors([])
  }
  const toggleTool = (tool: string, on: boolean) =>
    edit((d) => ({ tools: on ? [...d.tools, tool] : d.tools.filter((t) => t !== tool) }))
  const toggleSkill = (skill: string, on: boolean) =>
    edit((d) => ({ skills: on ? [...d.skills, skill] : d.skills.filter((s) => s !== skill) }))
  const runtimeSkills = useQuery({
    queryKey: qk.model(ontologyKey, 'lenses', lensKey, 'skills'),
    queryFn: () => model.listRuntimeSkills(ontologyKey, lensKey),
  })

  async function save() {
    setBusy(true)
    setSaveErrors([])
    try {
      const saved = await model.upsertAgent(ontologyKey, lensKey, key, toInput(draft))
      toast.success(isNew ? `Agent "${saved.name}" created` : `Agent "${saved.name}" saved`)
      if (isNew) leave(() => onSaved(saved))
      else onSaved(saved)
    } catch (error) {
      setFailed('save')
      setSaveErrors(assistantErrorLines(error))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (agent === null) return
    setBusy(true)
    try {
      await model.deleteAgent(ontologyKey, lensKey, agent.key)
      toast.success(`Agent "${agent.name}" deleted`)
      leave(() => onDeleted?.())
    } catch (error) {
      setFailed('delete')
      setSaveErrors(assistantErrorLines(error))
      setBusy(false)
    }
  }

  return (
    <AssistantEditorPage
      kind="agents"
      title={title}
      assistantKey={agent?.key ?? null}
      status={assistantStatus({ isNew, dirty, invalid: false })}
      onBack={onClose}
      test={
        <AssistantTestPanel kind="agents" aiEnabled={aiEnabled} hint="Ask the saved version and watch its tool calls and the entities it meets. Saving starts a new conversation.">
          {(actions) => (
            <AgentChat
              ontologyKey={ontologyKey}
              lensKey={lensKey}
              agentKey={agent?.key ?? null}
              name={agent?.name ?? title}
              description={agent?.description ?? null}
              blockedReason={blockedReason}
              remember={false}
              actions={actions}
            />
          )}
        </AssistantTestPanel>
      }
    >
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (canSave) void save() }}>
        <AssistantActionBar
          kind="agents"
          isNew={isNew}
          dirty={dirty}
          canSave={canSave}
          busy={busy}
          name={agent?.name ?? ''}
          errors={saveErrors}
          failed={failed}
          onDiscard={() => { reset(baseline); setSaveErrors([]) }}
          onDelete={() => void remove()}
          extras={
            <>
              {canUndo && (
                <Button type="button" size="sm" variant="ghost" data-testid="agent-undo-ai-edit" disabled={busy} onClick={() => { undo(); setSaveErrors([]) }}>
                  <Undo2 className="size-3.5" /> Undo AI edit
                </Button>
              )}
              {panel.available && (
                <Button type="button" size="sm" variant="ghost" data-testid="agent-ask-ai" onClick={() => panel.open({ focus: target })}>
                  <Sparkles className="size-3.5" /> Ask AI
                </Button>
              )}
            </>
          }
        />
        <AssistantIdentitySection
          kind="agents"
          isNew={isNew}
          name={draft.name}
          assistantKey={key}
          description={draft.description}
          existingKeys={existingKeys}
          disabled={busy}
          namePlaceholder="Research Assistant"
          descriptionHint="What this agent is for; shown in the Workbench."
          nameMark={<AiChangedMark field="name" label="Name" change={marks.name} />}
          descriptionMark={<AiChangedMark field="description" label="Description" change={marks.description} />}
          followName={false}
          onName={(name) => edit((d) => withName(d, name))}
          onKey={(value) => edit((d) => withKey(d, value))}
          onDescription={(description) => edit(() => ({ description }))}
        />
        <section className="grid gap-4 rounded-xl border bg-card p-4">
          <h3 className="text-[13px] font-semibold">Behaviour</h3>
          <div className="grid gap-1.5">
            <div className="flex items-center gap-2">
              <Label htmlFor="agent-prompt">System prompt</Label>
              <AiChangedMark field="systemPrompt" label="System prompt" change={marks.systemPrompt} />
            </div>
            <Textarea
              id="agent-prompt"
              data-testid="agent-prompt"
              value={draft.systemPrompt}
              disabled={busy}
              onChange={(e) => { const systemPrompt = e.target.value; edit(() => ({ systemPrompt })) }}
              rows={6}
              className="font-mono text-xs"
              placeholder="You are a helpful assistant for…"
            />
            <AgentSchemaNote ontologyKey={ontologyKey} lensKey={lensKey} />
          </div>
          <div className="grid gap-2">
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-2 text-[13px] font-medium">
                <Switch checked={draft.allTools} disabled={busy} data-testid="agent-all-tools" onCheckedChange={(allTools) => edit(() => ({ allTools }))} />
                All tools
              </label>
              <AiChangedMark field="tools" label="Tools" change={marks.tools} value={toolsValue} />
            </div>
            {!draft.allTools && (
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border p-3">
                {AGENT_TOOL_NAMES.map((tool) => (
                  <label key={tool} className="flex items-center gap-2 text-[13px]">
                    <Checkbox checked={draft.tools.includes(tool)} disabled={busy} data-testid={`agent-tool-${tool}`} onCheckedChange={(checked) => toggleTool(tool, checked === true)} />
                    <span className="font-mono text-xs">{tool}</span>
                  </label>
                ))}
                {draft.tools.length === 0 && (hasNoTools(baseline)
                  ? <p className="col-span-2 text-xs text-muted-foreground" data-testid="agent-no-tools">This agent has no tools: it answers from its prompt and the schema alone.</p>
                  : <p className="col-span-2 text-xs text-destructive">Select at least one tool.</p>)}
              </div>
            )}
          </div>
          <AgentSkillsField
            draft={draft}
            busy={busy}
            skills={runtimeSkills.data}
            onAll={(allSkills) => edit(() => ({ allSkills }))}
            onToggle={toggleSkill}
          />
        </section>
      </form>
      {dialog}
    </AssistantEditorPage>
  )
}

/**
 * The agent's skill allowlist: every runtime skill of the lens offered to
 * it, or the chosen ones. A skill whose affordances the agent's tools do
 * not give — or that writes, which no agent does — is never offered, so it
 * is shown with what it lacks.
 */
function AgentSkillsField({ draft, busy, skills, onAll, onToggle }: {
  draft: AgentDraft
  busy: boolean
  skills: RuntimeSkill[] | undefined
  onAll: (all: boolean) => void
  onToggle: (skill: string, on: boolean) => void
}) {
  const affordances = agentAffordances(draft.allTools ? null : draft.tools)
  const lacks = (skill: RuntimeSkill) => missingAffordances(skill.requires, affordances)
  return (
    <div className="grid gap-2">
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <Switch checked={draft.allSkills} disabled={busy} data-testid="agent-all-skills" onCheckedChange={onAll} />
        All skills
      </label>
      <p className="text-xs text-muted-foreground">
        The lens's runtime skills this agent may read: their descriptions go with its prompt, and it reads one when a
        question calls for it. It is offered only those its tools can follow.
      </p>
      {skills !== undefined && skills.length === 0 && (
        <p className="text-xs text-muted-foreground" data-testid="agent-no-lens-skills">This lens has no runtime skills.</p>
      )}
      {skills !== undefined && skills.length > 0 && (
        <div className="grid gap-1.5 rounded-lg border p-3">
          {skills.map((skill) => {
            const missing = lacks(skill)
            return (
              <label key={skill.key} className="flex items-start gap-2 text-[13px]">
                <Checkbox
                  checked={draft.allSkills || draft.skills.includes(skill.key)}
                  disabled={busy || draft.allSkills}
                  data-testid={`agent-skill-${skill.key}`}
                  onCheckedChange={(checked) => onToggle(skill.key, checked === true)}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="font-mono text-xs">{skill.key}</span>
                  {missing.length > 0 && (
                    <span className="ml-2 text-xs text-muted-foreground" data-testid={`agent-skill-${skill.key}-not-offered`}>
                      not offered: needs {missing.map(affordanceLabel).join(', ')}
                    </span>
                  )}
                </span>
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}

/**
 * Under the system prompt: the lens's schema always follows the prompt (or
 * the built-in one when it is empty). The text is read only when opened.
 */
function AgentSchemaNote({ ontologyKey, lensKey }: { ontologyKey: string; lensKey: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="grid gap-1.5">
      {/* The sentence wraps: kept on one line it would set the form's least width. */}
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 pt-1 text-xs text-muted-foreground">
          The schema this lens shows is always added after this prompt.
        </p>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="shrink-0"
          aria-expanded={open}
          data-testid="agent-schema-toggle"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Hide schema' : 'Show schema'}
        </Button>
      </div>
      {open && <AgentSchemaText ontologyKey={ontologyKey} lensKey={lensKey} />}
    </div>
  )
}

function AgentSchemaText({ ontologyKey, lensKey }: { ontologyKey: string; lensKey: string }) {
  const schema = useQuery({
    queryKey: qk.agentSchema(ontologyKey, lensKey),
    queryFn: () => getAgentSchema(ontologyKey, lensKey),
    refetchOnMount: 'always',
  })
  if (schema.isPending) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" /> Loading the schema…
      </p>
    )
  }
  if (schema.error) {
    return (
      <p className="text-xs text-destructive">
        Could not load the schema: {schema.error.message}{' '}
        <Button type="button" size="xs" variant="link" className="h-auto px-0" onClick={() => void schema.refetch()}>Retry</Button>
      </p>
    )
  }
  return (
    <pre
      data-testid="agent-schema-text"
      className="max-h-72 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-words"
    >
      {schema.data.text}
    </pre>
  )
}
