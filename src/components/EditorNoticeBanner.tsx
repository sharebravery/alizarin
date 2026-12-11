import { useText } from '@/lib/locale'
import { AlertCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
export function EditorNoticeBanner({
  message,
  testId,
  onDismiss,
}: {
  message: string | null
  testId: string
  onDismiss?: () => void
}) {
  const text = useText()
  if (!message) {
    return null
  }
  return (
    <div
      className="pointer-events-auto flex items-center gap-1 rounded-md border border-hairline bg-background px-2.5 py-1.5 text-[11px] text-foreground shadow-menu"
      data-testid={testId}
    >
      <div role="status" aria-label={message} className="flex min-w-0 flex-1 items-center gap-2">
        <AlertCircle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 break-words">{message}</span>
      </div>
      {onDismiss && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-6 shrink-0 hover:bg-muted"
          aria-label={text('Dismiss')}
          onClick={onDismiss}
        >
          <X className="size-3" aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
