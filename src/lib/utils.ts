import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Alizarin class combiner used by the shadcn/ui primitives.
 *
 * `twMerge` resolves Tailwind utility conflicts so project classes can
 * override primitive defaults without piling up competing utilities; plain
 * Alizarin CSS classes (e.g. `.lifecycle-action`) always win because they are
 * unlayered.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
