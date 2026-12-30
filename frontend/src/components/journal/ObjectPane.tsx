import { ArrowRight } from 'lucide-react'
import { memo } from 'react'
import type { JournalObjectDetail, JournalValue, JsonValue, RuntimeSchema } from '@/api/types'
import { LoadError } from '@/components/appdata/LoadError'
import { objectOperation, operationLabel, valueText } from '@/components/changesets/changesets'
import { ObjectType } from '@/components/ObjectType'
import { Skeleton } from '@/components/ui/skeleton'
import { ValueDiff } from '@/components/ValueDiff'
import { isShortText } from '@/lib/valueDiff'

/** The opened object with each value before and after the entry. */
export function ObjectPane({
  object,
  name,
  schema,
  missing,
  error,
  onRetry,
}: {
  object: JournalObjectDetail['object'] | undefined
  name: string | undefined
  schema: RuntimeSchema | undefined
  /** Why there is nothing to show, when that is no error. */
  missing: string | null
  error: Error | null
  onRetry: () => void
}) {
  return (
    <section aria-label="Object" className="flex min-h-0 min-w-0 flex-col">
      <h2 className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-[13px] font-medium">
        {object !== undefined && missing === null && (
          <>
            <span className="font-semibold whitespace-nowrap">{operationLabel(objectOperation(object))}</span>
            <ObjectType schema={schema} typeKey={object.type} />
            <span title={name} className="min-w-0 truncate">
              {name}
            </span>
          </>
        )}
      </h2>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {missing !== null ? (
          <p className="p-3 text-[13px] text-muted-foreground">{missing}</p>
        ) : object !== undefined ? (
          <Values object={object} />
        ) : error !== null ? (
          <div className="p-1.5">
            <LoadError message={error.message} onRetry={onRetry} />
          </div>
        ) : (
          <div className="space-y-2 p-3">
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        )}
      </div>
    </section>
  )
}

function Values({ object: { values } }: { object: JournalObjectDetail['object'] }) {
  if (values.length === 0) return <p className="p-3 text-[13px] text-muted-foreground">No properties</p>
  return (
    <>
      <p className="px-3 pt-2 text-xs text-muted-foreground">Before → after</p>
      <ul className="divide-y">
        {values.map((value) => (
          <li key={value.property} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-1.5 text-[13px]">
            <span
              className="w-36 shrink-0 truncate font-mono text-[12px] leading-5 text-muted-foreground"
              title={value.property}
            >
              {value.property}
            </span>
            <div className="min-w-0 flex-1 basis-48">
              <Change before={value.before} after={value.after} />
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}

const isLong = (value: JsonValue): value is string => typeof value === 'string' && !isShortText(value)

/** A long text scrolls in its own box, so that a document never pushes the other values away. */
const LONG_BOX = 'max-h-96 w-full overflow-y-auto rounded-md border bg-muted/20 px-2 py-1.5'

/** One value before and after: two texts, one of them long, as a diff, anything else side by side. */
const Change = memo(function Change({ before, after }: Pick<JournalValue, 'before' | 'after'>) {
  if (typeof before === 'string' && typeof after === 'string' && (isLong(before) || isLong(after))) {
    return (
      <div tabIndex={0} className={LONG_BOX}>
        <ValueDiff before={before} after={after} />
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <Side value={before} />
      <ArrowRight aria-label="changed to" className="size-3 shrink-0 text-muted-foreground" />
      <Side value={after} />
    </div>
  )
})

function Side({ value }: { value: JsonValue }) {
  if (value === null) return <span className="text-muted-foreground italic">no value</span>
  if (!isLong(value)) return <span className="min-w-0 break-words whitespace-pre-wrap">{valueText(value)}</span>
  return (
    <div tabIndex={0} className={`${LONG_BOX} text-xs leading-relaxed break-words whitespace-pre-wrap`}>
      {value}
    </div>
  )
}
