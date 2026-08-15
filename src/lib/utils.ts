import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Alizarin class combiner used by the shadcn/ui primitives.
 *
 * `twMerge` resolves Tailwind utility conflicts so project classes can
 * override primitive defaults without piling up competing utilities. Plain
 * unlayered CSS (e.g. the retained decorative/editor selectors) always wins
 * over layered Tailwind utilities.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
