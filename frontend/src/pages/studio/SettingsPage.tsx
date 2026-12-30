import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, History, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { toast } from 'sonner'
import * as model from '@/api/model'
import { qk } from '@/api/queryKeys'
import type { JournalSettings } from '@/api/types'
import { PageHeader } from '@/components/PageHeader'
import {
  deletesJournal,
  parseRetention,
  settingsChange,
  shownSettings,
  type JournalSettingsDraft,
} from '@/components/studio/journalSettings'
import { toastError } from '@/components/studio/lib'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

/** `/o/:ontologyKey/studio/settings` — the settings of the ontology: its journal. */
export function SettingsPage() {
  const { ontologyKey } = useParams<{ ontologyKey: string }>()
  if (ontologyKey === undefined) return null
  return (
    <div>
      <PageHeader title="Settings" />
      <div className="grid max-w-3xl gap-4 p-6">
        <JournalSection key={ontologyKey} ontologyKey={ontologyKey} />
      </div>
    </div>
  )
}

function JournalSection({ ontologyKey }: { ontologyKey: string }) {
  const settings = useQuery({
    queryKey: qk.model(ontologyKey, 'journal-settings'),
    queryFn: () => model.getJournalSettings(ontologyKey),
  })
  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="flex items-center gap-2 text-[13px] font-semibold">
        <History className="size-4 text-muted-foreground" /> Journal
      </h2>
      <p className="mt-1 text-[13px] text-muted-foreground">
        The journal records every change of the data, with the values before and after. The Workbench shows it
        through each lens.
      </p>
      {settings.data !== undefined ? (
        <JournalForm ontologyKey={ontologyKey} saved={settings.data} />
      ) : settings.isError ? (
        <p className="mt-3 text-[13px] text-destructive">{settings.error.message}</p>
      ) : (
        <Skeleton className="mt-3 h-24 w-64" />
      )}
    </section>
  )
}

/** The edits stay in the form until Save sends them. */
function JournalForm({ ontologyKey, saved }: { ontologyKey: string; saved: JournalSettings }) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<JournalSettingsDraft>({})
  const { enabled, retention } = shownSettings(saved, draft)
  const parsed = parseRetention(retention)
  const problem = 'problem' in parsed ? parsed.problem : null
  const change = settingsChange(saved, draft)

  const save = useMutation({
    mutationFn: (body: Partial<JournalSettings>) => model.updateJournalSettings(ontologyKey, body),
    onSuccess: (settings) => {
      queryClient.setQueryData(qk.model(ontologyKey, 'journal-settings'), settings)
      setDraft({})
      // Dropped, not only stale: after off and on, the same numbers name other entries.
      queryClient.removeQueries({ queryKey: qk.journal(ontologyKey) })
      toast.success('Journal settings saved')
    },
    onError: toastError,
  })

  return (
    <div className="mt-4 grid gap-4">
      <label className="flex w-fit items-center gap-2 text-[13px] font-medium">
        <Switch
          checked={enabled}
          disabled={save.isPending}
          onCheckedChange={(on) => setDraft({ ...draft, enabled: on })}
        />
        Keep a journal
      </label>

      <div className="grid gap-1.5">
        <Label htmlFor="journal-retention">Retention in days</Label>
        <Input
          id="journal-retention"
          inputMode="numeric"
          autoComplete="off"
          className="w-40"
          placeholder="No limit"
          value={retention}
          disabled={save.isPending}
          aria-invalid={problem !== null}
          aria-describedby="journal-retention-hint"
          onChange={(e) => setDraft({ ...draft, retention: e.target.value })}
        />
        <p
          id="journal-retention-hint"
          role={problem === null ? undefined : 'alert'}
          className={problem === null ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}
        >
          {problem ?? 'Older entries are deleted automatically. Empty: every entry is kept.'}
        </p>
      </div>

      {deletesJournal(saved, draft) && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-(--tc-amber-border) bg-(--tc-amber-bg) p-3 text-[13px]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-(--tc-amber)" />
          Saving switches the journal off and deletes all journal entries of this ontology for good. When it is
          switched on again, numbering starts again at 1.
        </p>
      )}

      <Button
        size="sm"
        className="w-fit"
        disabled={change === null || save.isPending}
        onClick={() => change !== null && save.mutate(change)}
      >
        {save.isPending && <Loader2 className="size-3.5 animate-spin" />}
        Save
      </Button>
    </div>
  )
}
