export interface LiteralMatchContext {
  query: string
  prefix: string
  suffix: string
}

export function matchesContext(before: string, after: string, hint: LiteralMatchContext): boolean {
  return (hint.prefix ? before.toLowerCase().endsWith(hint.prefix.toLowerCase()) : before.length === 0) &&
    (hint.suffix ? after.toLowerCase().startsWith(hint.suffix.toLowerCase()) : after.length === 0)
}
