'use client';

import { PERMISSION_ASSISTANT, progression, type EtatAssistant } from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';

/**
 * Carte de reprise de l'assistant, sur le tableau de bord (HRP-048, CA-5).
 *
 * Elle reste **tant que l'assistant n'est pas achevé**, et disparaît seule
 * quand il l'est. Une bannière qu'on ferme et qui ne revient pas laisserait
 * une entreprise à moitié configurée sans que rien ne le rappelle.
 */
export function CarteReprise(): React.JSX.Element | null {
  const t = useTranslations('assistant');
  const permissions = usePermissions();
  const etat = useRessource<EtatAssistant>(
    permissions.has(PERMISSION_ASSISTANT) ? '/assistant' : null,
    0,
  );

  const assistant = etat.valeur;
  if (!assistant || assistant.acheve) return null;

  const pourcentage = progression(assistant);

  // Une barre et rien d'autre : le détail des étapes est sur `/bienvenue`.
  // La barre entière est le lien, et son nom accessible dit où il mène.
  return (
    <Link
      href="/bienvenue"
      aria-label={t('reprise.reprendre', { pourcentage })}
      title={t('reprise.etapes', { faites: assistant.terminees, total: assistant.total })}
      className="bg-card shadow-card border-border-soft hover:border-border flex items-center gap-4 rounded-xl border px-5 py-3 transition-colors"
    >
      <span className="shrink-0 text-sm font-medium">{t('reprise.titre')}</span>
      <span
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pourcentage}
        aria-label={t('reprise.titre')}
        className="bg-chart-track h-2 flex-1 overflow-hidden rounded-full"
      >
        <span
          className="from-primary to-chart-2 block h-full rounded-full bg-gradient-to-r transition-[width] duration-500"
          style={{ width: `${String(pourcentage)}%` }}
        />
      </span>
      <span className="text-primary shrink-0 text-sm font-semibold tabular-nums">
        {t('reprise.progression', { pourcentage })}
      </span>
    </Link>
  );
}
