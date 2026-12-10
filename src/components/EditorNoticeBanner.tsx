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
  onDismiss: () => void
}) {
  const text = useText()
  if (!message) {
    return null
  }
  return (
    <div
      className="flex items-center justify-between border-b border-hairline bg-muted/60 px-4 py-1.5 text-[11px] text-foreground"
      data-testid={testId}
      role="status"
      aria-label={message}
    >
      <div className="flex items-center gap-2">
        <AlertCircle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>{message}</span>
      </div>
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
    </div>
  )
}
