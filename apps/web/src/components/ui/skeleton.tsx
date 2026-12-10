import { cn } from '@/lib/utils';

/** Bloc de chargement. Purement décoratif : masqué aux lecteurs d'écran. */
export function Skeleton({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      className={cn('bg-muted animate-pulse rounded-md', className)}
      {...props}
    />
  );
}
