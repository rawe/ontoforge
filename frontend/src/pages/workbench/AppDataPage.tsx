import { Braces, Plus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useAppDataCollections } from '@/api/hooks'
import { ListPane, ListRow } from '@/components/appdata/ListPane'
import { NewRecordDialog } from '@/components/appdata/NewRecordDialog'
import { RecordPane, type RecordView } from '@/components/appdata/RecordPane'
import { RecordsPane } from '@/components/appdata/RecordsPane'
import { useAccess } from '@/components/auth/useAccess'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { appDataSearch, lastPageOffset } from '@/lib/appData'

/**
 * `/o/:ontologyKey/w/:lensKey/app-data` — the JSON records client
 * applications keep beside the ontology: collections, the records of one, and
 * one record, side by side. `?collection=…&key=…` is the selection. Every lens
 * shows the same data; writing takes a Writer and happens at once, whatever
 * changeset is pinned.
 */
export function AppDataPage() {
  const { ontologyKey, lensKey } = useParams<{ ontologyKey: string; lensKey: string }>()
  if (ontologyKey === undefined || lensKey === undefined) return null
  return <AppData key={`${ontologyKey}/${lensKey}`} ontologyKey={ontologyKey} lensKey={lensKey} />
}

function AppData({ ontologyKey, lensKey }: { ontologyKey: string; lensKey: string }) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const collection = searchParams.get('collection')
  const key = collection === null ? null : searchParams.get('key')
  // Not `useCanEdit`: app data cannot be staged, so a Proposer never edits it.
  const canWrite = useAccess().canWrite(ontologyKey, lensKey)

  const [offset, setOffset] = useState(0)
  const collections = useAppDataCollections(ontologyKey, lensKey, offset)
  const [view, setView] = useState<RecordView>('tree')
  const [creating, setCreating] = useState(false)

  // The shown page has vanished with its last collection: back to the last one left.
  if (
    collections.data !== undefined &&
    !collections.isPlaceholderData &&
    offset > lastPageOffset(collections.data.total)
  ) {
    setOffset(lastPageOffset(collections.data.total))
  }

  const empty = collections.isSuccess && collections.data.total === 0
  const newButton = canWrite && (
    <Button size="sm" onClick={() => setCreating(true)}>
      <Plus className="size-3.5" />
      New
    </Button>
  )

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="App data" actions={(!collections.isPending && !empty && newButton) || undefined} className="shrink-0" />

      {empty ? (
        <EmptyState icon={Braces} title="No app data yet" action={newButton || undefined} />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[clamp(9rem,20%,16rem)_clamp(11rem,28%,24rem)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
          <ListPane
            title="Collections"
            page={collections.data}
            error={collections.error}
            onRetry={() => void collections.refetch()}
            onOffsetChange={setOffset}
          >
            {(item) => (
              <ListRow
                key={item.collection}
                search={appDataSearch(item.collection)}
                selected={item.collection === collection}
                name={item.collection}
              />
            )}
          </ListPane>
          {collection !== null && (
            <RecordsPane
              key={collection}
              ontologyKey={ontologyKey}
              lensKey={lensKey}
              collection={collection}
              selectedKey={key}
              onOpen={(opened) => navigate({ search: appDataSearch(collection, opened) })}
            />
          )}
          {collection !== null && key !== null && (
            <RecordPane
              key={appDataSearch(collection, key)}
              ontologyKey={ontologyKey}
              lensKey={lensKey}
              collection={collection}
              recordKey={key}
              canWrite={canWrite}
              view={view}
              onViewChange={setView}
              onDeleted={(collectionGone) =>
                navigate({ search: collectionGone ? '' : appDataSearch(collection) }, { replace: true })
              }
            />
          )}
        </div>
      )}

      <NewRecordDialog
        open={creating}
        ontologyKey={ontologyKey}
        lensKey={lensKey}
        collection={collection}
        onClose={() => setCreating(false)}
        onCreated={(inCollection, created) => {
          setCreating(false)
          navigate({ search: appDataSearch(inCollection, created) })
        }}
      />
    </div>
  )
}
