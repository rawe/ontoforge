import { History, X } from 'lucide-react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useEntityNames, useJournalEntries, useRuntimeSchema } from '@/api/hooks'
import { ApiError } from '@/api/http'
import { EmptyState } from '@/components/EmptyState'
import { EntriesPane } from '@/components/journal/EntriesPane'
import { EntryPanes } from '@/components/journal/EntryPanes'
import { entityText, journalSearch, parseJournalSearch } from '@/components/journal/journal'
import { ObjectType } from '@/components/ObjectType'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'

/**
 * `/o/:ontologyKey/w/:lensKey/journal` — what each transaction changed in the
 * data, as the lens shows it: the entries, the objects of one, and one
 * object's values before and after, side by side. `?entry=…&object=…` is the
 * selection; `objectId=…&type=…` narrows everything to the history of one
 * entity, deleted ones included.
 */
export function JournalPage() {
  const { ontologyKey, lensKey } = useParams<{ ontologyKey: string; lensKey: string }>()
  if (ontologyKey === undefined || lensKey === undefined) return null
  return <Journal key={`${ontologyKey}/${lensKey}`} ontologyKey={ontologyKey} lensKey={lensKey} />
}

function Journal({ ontologyKey, lensKey }: { ontologyKey: string; lensKey: string }) {
  const [searchParams] = useSearchParams()
  const selection = parseJournalSearch(searchParams)
  const { objectId, entry } = selection
  const entries = useJournalEntries(ontologyKey, lensKey, objectId)

  // Also when it was switched off after these entries were read.
  const off = entries.error instanceof ApiError && entries.error.journalOff
  const empty = entries.data?.pages[0].entries.length === 0

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Journal" className="shrink-0" />
      {off ? (
        <EmptyState icon={History} title="The journal of this ontology is off" />
      ) : (
        <>
          {objectId !== undefined && (
            <HistoryFilter
              ontologyKey={ontologyKey}
              lensKey={lensKey}
              objectId={objectId}
              type={selection.type}
              clearedSearch={journalSearch({ ...selection, objectId: undefined })}
            />
          )}
          {empty ? (
            <EmptyState
              icon={History}
              title={objectId === undefined ? 'No journal entries' : 'No journal entries for this entity'}
              description={objectId === undefined ? 'Changes of the data that this lens shows appear here.' : undefined}
            />
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-[clamp(11rem,24%,18rem)_clamp(13rem,32%,26rem)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
              <EntriesPane key={objectId} entries={entries} selection={selection} />
              {entry !== undefined && (
                <EntryPanes
                  key={`${entry}/${objectId}`}
                  ontologyKey={ontologyKey}
                  lensKey={lensKey}
                  selection={{ ...selection, entry }}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** Says whose history is shown, and leads back to the whole journal. */
function HistoryFilter({
  ontologyKey,
  lensKey,
  objectId,
  type,
  clearedSearch,
}: {
  ontologyKey: string
  lensKey: string
  objectId: string
  type: string | undefined
  clearedSearch: string
}) {
  const navigate = useNavigate()
  const schema = useRuntimeSchema(ontologyKey, lensKey).data
  const names = useEntityNames(ontologyKey, lensKey, type === undefined ? [] : [{ type, id: objectId }])
  return (
    <div className="flex shrink-0 items-center gap-2 border-b bg-muted/30 px-6 py-1.5 text-[13px]">
      <span className="text-muted-foreground">History of</span>
      {type !== undefined && <ObjectType schema={schema} typeKey={type} />}
      <span title={objectId} className="min-w-0 truncate font-medium">
        {entityText(objectId, names)}
      </span>
      <Button variant="ghost" size="xs" onClick={() => navigate({ search: clearedSearch })}>
        <X className="size-3" />
        Show the whole journal
      </Button>
    </div>
  )
}
