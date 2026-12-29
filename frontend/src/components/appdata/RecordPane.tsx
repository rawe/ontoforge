import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Loader2, Pencil, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { useAppDataRecord } from '@/api/hooks'
import { ApiError } from '@/api/http'
import { qk } from '@/api/queryKeys'
import * as runtime from '@/api/runtime'
import type { AppDataRecord, JsonValue } from '@/api/types'
import { JsonEditor } from '@/components/appdata/JsonEditor'
import { JsonTree } from '@/components/appdata/JsonTree'
import { LoadError } from '@/components/appdata/LoadError'
import { COLLAPSED, EXPANDED, hasEntries } from '@/components/appdata/treeRows'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatJson, nameProblem, parseJson } from '@/lib/appData'

export type RecordView = 'tree' | 'raw'

interface RecordPaneProps {
  ontologyKey: string
  lensKey: string
  collection: string
  recordKey: string
  canWrite: boolean
  view: RecordView
  onViewChange: (view: RecordView) => void
  /** Told once the record is gone, and whether its collection went with it. */
  onDeleted: (collectionGone: boolean) => void
}

/** The opened record, read by its own address, so that a link works from any page of the lists. */
export function RecordPane({
  ontologyKey,
  lensKey,
  collection,
  recordKey,
  canWrite,
  view,
  onViewChange,
  onDeleted,
}: RecordPaneProps) {
  const queryClient = useQueryClient()
  const record = useAppDataRecord(ontologyKey, lensKey, collection, recordKey)
  /** The text being edited; null while the record is only shown. */
  const [draft, setDraft] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const show = (shown: AppDataRecord) =>
    queryClient.setQueryData(qk.appData(ontologyKey, lensKey, 'record', collection, recordKey), shown)
  const refresh = () => void queryClient.invalidateQueries({ queryKey: qk.appData(ontologyKey) })

  // Editing starts from the stored value, not from the one on screen.
  const edit = useMutation({
    mutationFn: () => runtime.getAppDataRecord(ontologyKey, lensKey, collection, recordKey),
    onSuccess: (current) => {
      show(current)
      setDraft(formatJson(current.value))
    },
    onError: (err) => {
      toast.error(err.message)
      refresh()
    },
  })

  const missing =
    nameProblem('Collection', collection) !== null ||
    nameProblem('Key', recordKey) !== null ||
    (record.error instanceof ApiError && record.error.appDataMissing)

  if (draft !== null) {
    return (
      <RecordEditor
        ontologyKey={ontologyKey}
        lensKey={lensKey}
        collection={collection}
        recordKey={recordKey}
        initialText={draft}
        onCancel={() => setDraft(null)}
        onSaved={(saved) => {
          show(saved)
          setDraft(null)
          refresh()
        }}
      />
    )
  }

  return (
    <Frame
      recordKey={recordKey}
      actions={
        canWrite &&
        !missing &&
        record.data !== undefined && (
          <>
            <Button variant="outline" size="xs" disabled={edit.isPending} onClick={() => edit.mutate()}>
              {edit.isPending ? <Loader2 className="size-3 animate-spin" /> : <Pencil className="size-3" />}
              Edit
            </Button>
            <Button variant="outline" size="xs" onClick={() => setDeleting(true)}>
              <Trash2 className="size-3" />
              Delete
            </Button>
          </>
        )
      }
    >
      {missing ? (
        <p className="p-3 text-[13px] text-muted-foreground">No such record</p>
      ) : record.data !== undefined ? (
        <ValueView value={record.data.value} view={view} onViewChange={onViewChange} />
      ) : record.isError ? (
        <div className="p-1.5">
          <LoadError message={record.error.message} onRetry={() => void record.refetch()} />
        </div>
      ) : (
        <div className="space-y-2 p-3">
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      <DeleteRecordDialog
        ontologyKey={ontologyKey}
        lensKey={lensKey}
        collection={collection}
        recordKey={recordKey}
        open={deleting}
        onClose={() => setDeleting(false)}
        onDeleted={onDeleted}
      />
    </Frame>
  )
}

/** The pane's title row over its content. */
function Frame({ recordKey, actions, children }: { recordKey: string; actions: ReactNode; children: ReactNode }) {
  return (
    <section aria-label="Record" className="flex min-h-0 min-w-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b px-3">
        <h2 title={recordKey} className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-medium">
          {recordKey}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  )
}

/** The value as a tree or as JSON text; both show and copy the whole of it. */
function ValueView({
  value,
  view,
  onViewChange,
}: {
  value: JsonValue
  view: RecordView
  onViewChange: (view: RecordView) => void
}) {
  const [tree, setTree] = useState(COLLAPSED)
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-3 py-1">
        <Tabs value={view} onValueChange={(v) => onViewChange(v as RecordView)}>
          <TabsList className="group-data-horizontal/tabs:h-7">
            <TabsTrigger value="tree" className="text-xs">
              Tree
            </TabsTrigger>
            <TabsTrigger value="raw" className="text-xs">
              Raw
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="flex-1" />
        {view === 'tree' && hasEntries(value) && (
          <>
            <Button variant="ghost" size="xs" onClick={() => setTree(EXPANDED)}>
              Expand all
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setTree(COLLAPSED)}>
              Collapse all
            </Button>
          </>
        )}
        <CopyValueButton value={value} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {view === 'tree' ? (
          <JsonTree value={value} state={tree} onStateChange={setTree} />
        ) : (
          <RawValue value={value} />
        )}
      </div>
    </>
  )
}

function RawValue({ value }: { value: JsonValue }) {
  const text = useMemo(() => formatJson(value), [value])
  return <JsonEditor value={text} aria-label="Value as JSON" />
}

/** Copies the whole value as JSON, built only on the click. */
function CopyValueButton({ value }: { value: JsonValue }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatJson(value))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Could not copy')
    }
  }
  return (
    <Button variant="ghost" size="xs" onClick={() => void copy()}>
      {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
      Copy
    </Button>
  )
}

/** The value as JSON text to change; saving replaces the whole value, whatever it is by then. */
function RecordEditor({
  ontologyKey,
  lensKey,
  collection,
  recordKey,
  initialText,
  onCancel,
  onSaved,
}: {
  ontologyKey: string
  lensKey: string
  collection: string
  recordKey: string
  initialText: string
  onCancel: () => void
  onSaved: (record: AppDataRecord) => void
}) {
  const [text, setText] = useState(initialText)
  const [problem, setProblem] = useState<string | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const save = useMutation({
    mutationFn: (value: JsonValue) =>
      runtime.putAppDataRecord(ontologyKey, lensKey, { collection, key: recordKey, value }),
    onSuccess: onSaved,
    onError: (err) => {
      if (mounted.current) setProblem(err.message)
      // Another record is open by now; the failure must not go unnoticed.
      else toast.error(`'${recordKey}' was not saved: ${err.message}`)
    },
  })

  const submit = () => {
    const parsed = parseJson(text)
    if ('problem' in parsed) return setProblem(parsed.problem)
    setProblem(null)
    save.mutate(parsed.value)
  }

  return (
    <Frame
      recordKey={recordKey}
      actions={
        <>
          <Button variant="outline" size="xs" disabled={save.isPending} onClick={onCancel}>
            Cancel
          </Button>
          <Button size="xs" disabled={save.isPending} onClick={submit}>
            {save.isPending && <Loader2 className="size-3 animate-spin" />}
            Save
          </Button>
        </>
      }
    >
      {problem !== null && (
        <p role="alert" className="shrink-0 border-b px-3 py-1.5 text-xs wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
      <div className="min-h-0 flex-1">
        <JsonEditor
          value={text}
          readOnly={save.isPending}
          onChange={(next) => {
            setText(next)
            setProblem(null)
          }}
          autoFocus
          aria-label="Value as JSON"
        />
      </div>
    </Frame>
  )
}

function DeleteRecordDialog({
  ontologyKey,
  lensKey,
  collection,
  recordKey,
  open,
  onClose,
  onDeleted,
}: {
  ontologyKey: string
  lensKey: string
  collection: string
  recordKey: string
  open: boolean
  onClose: () => void
  onDeleted: (collectionGone: boolean) => void
}) {
  const queryClient = useQueryClient()
  const remove = useMutation({
    mutationFn: async () => {
      try {
        await runtime.deleteAppDataRecord(ontologyKey, lensKey, collection, recordKey)
      } catch (err) {
        // Someone else was first: gone is gone.
        if (!(err instanceof ApiError && err.appDataMissing)) throw err
      }
      // The record is gone whether or not this read succeeds.
      return runtime
        .listAppDataRecords(ontologyKey, lensKey, collection, { limit: 1, offset: 0 })
        .then((left) => left.total === 0)
        .catch(() => false)
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: qk.appData(ontologyKey) }),
  })

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !remove.isPending && onClose()}>
      <AlertDialogContent className="data-[size=default]:sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete record?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <dl className="grid max-h-60 w-full grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 overflow-y-auto text-left">
              <dt>Collection</dt>
              <dd className="font-mono wrap-anywhere whitespace-pre-wrap text-foreground">{collection}</dd>
              <dt>Key</dt>
              <dd className="font-mono wrap-anywhere whitespace-pre-wrap text-foreground">{recordKey}</dd>
            </dl>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate(undefined, { onSuccess: onDeleted })}
          >
            {remove.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
