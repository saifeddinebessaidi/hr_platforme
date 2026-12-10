'use client';

import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { cn } from '@/lib/utils';

type Etat = 'verification' | 'disponible' | 'indisponible';

/**
 * Sonde l'API depuis le navigateur — preuve visible que les deux applications
 * se parlent (HRP-001, CA-1). L'état est porté par une icône **et** un texte,
 * jamais par la seule couleur.
 */
export function HealthBadge(): React.JSX.Element {
  const t = useTranslations('accueil.sante');
  const [etat, setEtat] = React.useState<Etat>('verification');

  React.useEffect(() => {
    const controller = new AbortController();
    const base = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4100';

    fetch(`${base}/api/v1/health`, { signal: controller.signal })
      .then((response) => setEtat(response.ok ? 'disponible' : 'indisponible'))
      .catch(() => {
        if (!controller.signal.aborted) setEtat('indisponible');
      });

    return () => controller.abort();
  }, []);

  const Icone = etat === 'disponible' ? CheckCircle2 : etat === 'indisponible' ? XCircle : Loader2;

  return (
    <p
      aria-live="polite"
      className={cn(
        'inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm',
        etat === 'disponible' && 'bg-success-surface text-success-on-surface border-success/40',
        etat === 'indisponible' &&
          'bg-destructive-surface text-destructive-on-surface border-destructive/40',
        etat === 'verification' && 'bg-muted text-muted-foreground border-border',
      )}
    >
      <Icone
        aria-hidden="true"
        className={cn('size-4', etat === 'verification' && 'animate-spin')}
      />
      {t(etat)}
    </p>
  );
}
