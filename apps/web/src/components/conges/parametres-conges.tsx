'use client';

import { PERMISSIONS } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { cn } from '@/lib/utils';
import { OngletAcquisition } from './onglet-acquisition';
import { OngletJoursFeries } from './onglet-jours-feries';
import { OngletTypes } from './onglet-types';

/**
 * Écran `CFG-LEA-001` — paramètres des congés (HRP-057).
 *
 * Trois onglets, et un seul filtre pour les trois : « afficher les archivés »
 * répond à la même question partout, et le dupliquer onglet par onglet
 * donnerait trois états à se rappeler. L'onglet Acquisition n'a pas
 * d'archivés — une règle ne s'archive pas, elle se remplace par une version
 * (`HRP-056`, CA-2) — et le filtre n'y change donc rien.
 *
 * **La lecture seule est un état de l'écran, pas une absence de boutons**
 * (`CA-5`) : l'écran le dit en toutes lettres, parce qu'un responsable qui ne
 * trouve pas le bouton « Ajouter » conclut à une panne. Cela ne protège rien
 * — le serveur refuse de toute façon (`HRP-031`) — mais cela explique.
 */

const ONGLETS = ['types', 'acquisition', 'joursFeries'] as const;

type Onglet = (typeof ONGLETS)[number];

export function ParametresConges(): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.CONGES_POLITIQUE_CONFIGURER);

  const [onglet, setOnglet] = React.useState<Onglet>('types');
  const [inclureArchives, setInclureArchives] = React.useState(false);

  return (
    <div className="space-y-6">
      {peutConfigurer ? null : (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('lectureSeule')}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div role="tablist" aria-label={t('onglets.legende')} className="flex flex-wrap gap-1">
          {ONGLETS.map((candidat) => (
            <button
              key={candidat}
              type="button"
              role="tab"
              id={`onglet-${candidat}`}
              aria-selected={onglet === candidat}
              aria-controls={`panneau-${candidat}`}
              onClick={() => setOnglet(candidat)}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium',
                onglet === candidat
                  ? 'bg-primary text-primary-foreground'
                  : 'hover:bg-muted text-muted-foreground',
              )}
            >
              {t(`onglets.${candidat}`)}
            </button>
          ))}
        </div>

        {onglet === 'acquisition' ? null : (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={inclureArchives}
              onChange={(evenement) => setInclureArchives(evenement.target.checked)}
            />
            {t('afficherArchives')}
          </label>
        )}
      </div>

      <div
        role="tabpanel"
        id={`panneau-${onglet}`}
        aria-labelledby={`onglet-${onglet}`}
        tabIndex={-1}
      >
        {onglet === 'types' ? (
          <OngletTypes peutConfigurer={peutConfigurer} inclureArchives={inclureArchives} />
        ) : null}
        {onglet === 'acquisition' ? <OngletAcquisition peutConfigurer={peutConfigurer} /> : null}
        {onglet === 'joursFeries' ? (
          <OngletJoursFeries peutConfigurer={peutConfigurer} inclureArchives={inclureArchives} />
        ) : null}
      </div>
    </div>
  );
}
