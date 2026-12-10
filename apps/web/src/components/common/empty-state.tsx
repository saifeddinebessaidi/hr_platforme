'use client';

import { Inbox } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

export interface EmptyStateProps {
  title?: string | undefined;
  description?: string | undefined;
  /** Action proposée pour sortir de l'état vide (créer, réinitialiser les filtres…). */
  action?: React.ReactNode | undefined;
  className?: string | undefined;
}

/** État vide (HRP-005). Toujours accompagné d'une sortie possible, si elle existe. */
export function EmptyState({
  title,
  description,
  action,
  className,
}: EmptyStateProps): React.JSX.Element {
  const t = useTranslations('etats.vide');

  return (
    <div
      className={cn(
        'border-border flex flex-col items-center gap-3 rounded-md border border-dashed px-6 py-12 text-center',
        className,
      )}
    >
      <Inbox aria-hidden="true" className="text-muted-foreground size-8" />
      <p className="font-medium">{title ?? t('titre')}</p>
      <p className="text-muted-foreground max-w-prose text-sm">{description ?? t('description')}</p>
      {action}
    </div>
  );
}
