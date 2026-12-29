import { Button } from '@/components/ui/button'

/** Stands where a list or record would be that could not be read. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="px-1.5 py-1 text-[13px]">
      <p role="alert" className="wrap-anywhere text-destructive">
        {message}
      </p>
      <Button variant="outline" size="xs" className="mt-2" onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}
