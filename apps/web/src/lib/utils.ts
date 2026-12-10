import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Fusionne des classes Tailwind en résolvant les conflits de la dernière. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
