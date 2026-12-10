'use client';

import { useTranslations } from 'next-intl';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export interface LoadingStateProps {
  /** Nombre de lignes de substitution affichées. */
  rows?: number | undefined;
  className?: string | undefined;
}

/**
 * État de chargement (HRP-005).
 *
 * Les blocs animés sont décoratifs ; l'information est portée par la zone
 * `role="status"`, annoncée par les lecteurs d'écran.
 */
export function LoadingState({ rows = 3, className }: LoadingStateProps): React.JSX.Element {
  const t = useTranslations('etats.chargement');

  return (
    <div className={cn('space-y-3', className)} role="status" aria-busy="true">
      <span className="sr-only">{t('description')}</span>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}
