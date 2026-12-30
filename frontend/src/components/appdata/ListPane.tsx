import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { ListResponse } from '@/api/types'
import { LoadError } from '@/components/appdata/LoadError'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { pagePosition } from '@/lib/appData'
import { cn } from '@/lib/utils'

interface ListPaneProps<T> {
  title: string
  /** Between the title and the list. */
  toolbar?: ReactNode
  /** Said of a page without items. */
  emptyText?: string
  /** The shown page; undefined while loading. */
  page: ListResponse<T> | undefined
  /** Why there is no page; a page that merely could not be refreshed stays. */
  error: Error | null
  onRetry: () => void
  onOffsetChange: (offset: number) => void
  children: (item: T) => ReactNode
}

/** One of a page's lists: title, scrolling rows, and the pager below them. */
export function ListPane<T>({ title, toolbar, emptyText = 'No records', page, error, onRetry, onOffsetChange, children }: ListPaneProps<T>) {
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-col border-r">
      <h2 title={title} className="flex h-10 shrink-0 items-center border-b px-3 text-[13px] font-medium">
        <span className="truncate">{title}</span>
      </h2>
      {toolbar}
      {/* Keyed by page: a new page starts at its top. */}
      <div key={page?.offset} className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {page === undefined && error !== null ? (
          <LoadError message={error.message} onRetry={onRetry} />
        ) : page === undefined ? (
          <div className="space-y-1.5 p-1.5">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        ) : page.total === 0 ? (
          <p className="px-1.5 py-1 text-[13px] text-muted-foreground">{emptyText}</p>
        ) : (
          <ul>{page.items.map(children)}</ul>
        )}
      </div>
      {page !== undefined && page.total > 0 && (
        <div className="flex h-9 shrink-0 items-center border-t pr-1 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground">
            {pagePosition(page)}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={page.offset === 0}
            onClick={() => onOffsetChange(Math.max(0, page.offset - page.limit))}
            aria-label={`Previous page of ${title}`}
          >
            <ChevronLeft className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={page.offset + page.limit >= page.total}
            onClick={() => onOffsetChange(page.offset + page.limit)}
            aria-label={`Next page of ${title}`}
          >
            <ChevronRight className="size-3.5" />
          </Button>
        </div>
      )}
    </section>
  )
}

/** A row of a list: a link, so that every selection has an address. */
export function ListLink({
  search,
  selected,
  className,
  children,
}: {
  search: string
  selected: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <li>
      <Link
        to={{ search }}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'block rounded-md px-1.5 py-1',
          'transition-colors duration-100 hover:bg-muted/60',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/60',
          selected && 'bg-muted',
          className,
        )}
      >
        {children}
      </Link>
    </li>
  )
}

/** A row that is a name, with an optional preview below. */
export function ListRow({
  search,
  selected,
  name,
  preview,
}: {
  search: string
  selected: boolean
  name: string
  preview?: string
}) {
  return (
    <ListLink search={search} selected={selected} className="font-mono text-[12px] leading-4">
      <span title={name} className="block truncate">
        {name}
      </span>
      {preview !== undefined && (
        <span className="block truncate text-[11px] text-muted-foreground">{preview}</span>
      )}
    </ListLink>
  )
}
