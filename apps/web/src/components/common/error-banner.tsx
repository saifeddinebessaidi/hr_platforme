'use client';

import { ERROR_CODES, type ErrorCode } from '@hrp/shared';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface ErrorBannerProps {
  /** Code renvoyé par l'API. Le texte français est résolu ici, pas côté serveur. */
  code?: ErrorCode | undefined;
  /** Message déjà traduit, lorsqu'il ne vient pas d'un code d'API. */
  message?: string | undefined;
  /** Identifiant de corrélation à communiquer au support (HRP-008). */
  traceId?: string | undefined;
  onRetry?: (() => void) | undefined;
  className?: string | undefined;
}

/**
 * Bandeau d'erreur (HRP-005).
 *
 * L'API renvoie un code, jamais une phrase française (HRP-007) : la traduction
 * se fait ici. La couleur n'est pas seule porteuse d'information — une icône et
 * le mot « erreur » l'accompagnent.
 */
export function ErrorBanner({
  code = ERROR_CODES.INTERNAL_ERROR,
  message,
  traceId,
  onRetry,
  className,
}: ErrorBannerProps): React.JSX.Element {
  const t = useTranslations();

  return (
    <div
      role="alert"
      className={cn(
        'bg-destructive-surface text-destructive-on-surface border-destructive/40 flex flex-col gap-2 rounded-md border px-4 py-3 text-sm',
        className,
      )}
    >
      <p className="flex items-center gap-2 font-medium">
        <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
        {t('etats.erreur.titre')}
      </p>
      <p>{message ?? t(`erreurs.${code}`)}</p>
      {traceId ? (
        <p className="font-mono text-xs opacity-80">{t('etats.erreur.identifiant', { traceId })}</p>
      ) : null}
      {onRetry ? (
        <div>
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t('actions.reessayer')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
