'use client';

import { PERMISSIONS } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { cn } from '@/lib/utils';
import { OngletChamps } from './onglet-champs';
import { OngletDepartements } from './onglet-departements';
import { OngletGrades } from './onglet-grades';
import { OngletSites } from './onglet-sites';

/**
 * Écran `CFG-SET-001` — paramètres de l'entreprise (HRP-034).
 *
 * Quatre onglets, et un seul filtre pour les quatre : « afficher les
 * archivés » répond à la même question partout, et le dupliquer onglet par
 * onglet donnerait quatre états à se rappeler. Le quatrième — les champs du
 * dossier (`HRP-035`) — partage les deux mêmes permissions que les trois
 * autres : un écran dont la lecture seule changerait d'un onglet à l'autre
 * serait imprévisible.
 *
 * **La lecture seule est un état de l'écran, pas une absence de boutons**
 * (`CA-4`) : l'écran le dit en toutes lettres, parce qu'un administrateur qui
 * ne trouve pas le bouton « Ajouter » conclut à une panne. Cela ne protège
 * rien — le serveur refuse de toute façon (`HRP-031`) — mais cela explique.
 */

const ONGLETS = ['sites', 'departements', 'grades', 'champs'] as const;

type Onglet = (typeof ONGLETS)[number];

export function ParametresStructure(): React.JSX.Element {
  const t = useTranslations('parametres');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONFIGURER);

  const [onglet, setOnglet] = React.useState<Onglet>('sites');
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

        {/* `CA-2` — les archivés sont masqués par défaut, retrouvés sur demande. */}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={inclureArchives}
            onChange={(evenement) => setInclureArchives(evenement.target.checked)}
          />
          {t('afficherArchives')}
        </label>
      </div>

      <div
        role="tabpanel"
        id={`panneau-${onglet}`}
        aria-labelledby={`onglet-${onglet}`}
        tabIndex={-1}
      >
        {onglet === 'sites' ? (
          <OngletSites peutConfigurer={peutConfigurer} inclureArchives={inclureArchives} />
        ) : null}
        {onglet === 'departements' ? (
          <OngletDepartements peutConfigurer={peutConfigurer} inclureArchives={inclureArchives} />
        ) : null}
        {onglet === 'grades' ? (
          <OngletGrades peutConfigurer={peutConfigurer} inclureArchives={inclureArchives} />
        ) : null}
        {onglet === 'champs' ? (
          <OngletChamps peutConfigurer={peutConfigurer} inclureArchives={inclureArchives} />
        ) : null}
      </div>
    </div>
  );
}
