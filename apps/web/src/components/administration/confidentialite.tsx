'use client';

import { PERMISSIONS } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { cn } from '@/lib/utils';
import { OngletDemandes } from './onglet-demandes';
import { OngletExtraction } from './onglet-extraction';
import { OngletRegistre } from './onglet-registre';
import { OngletRetention } from './onglet-retention';

/**
 * Écran `CFG-PRV-001` — données et confidentialité (`HRP-099`, `NFR-CMP-01`).
 *
 * **Deux permissions et non une** (`HRP-034`, `HRP-077`, `HRP-092`) :
 * `administration.confidentialite.consulter` ouvre l'écran — un auditeur
 * relit les durées et le registre sans y toucher —, `…configurer` autorise à
 * régler une durée et à tenir le registre. C'est ce qui rend la lecture seule
 * possible sans la bricoler à l'affichage.
 *
 * **La lecture seule est un état de l'écran, pas une absence de boutons**
 * (`HRP-057`) : un administrateur qui ne trouve pas le bouton conclut à une
 * panne. Cela ne protège rien — le serveur refuse de toute façon (`HRP-031`)
 * — mais cela explique.
 *
 * **Trois onglets et non deux**, bien que « demandes » et « registre » lisent
 * la même table : l'un sert à traiter ce qui reste ouvert, l'autre à rendre
 * compte de tout ce qui a été reçu. Fondre les deux aurait noyé la file de
 * travail du jour dans l'historique d'un contrôle.
 */
const ONGLETS = ['retention', 'demandes', 'registre', 'extraction', 'synthese'] as const;

type Onglet = (typeof ONGLETS)[number];

export function ConfidentialiteEcran(): React.JSX.Element {
  const t = useTranslations('confidentialite');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER);

  const [onglet, setOnglet] = React.useState<Onglet>('retention');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      {peutConfigurer ? null : (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('lectureSeule')}
        </p>
      )}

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

      <div
        role="tabpanel"
        id={`panneau-${onglet}`}
        aria-labelledby={`onglet-${onglet}`}
        tabIndex={-1}
      >
        {onglet === 'retention' ? <OngletRetention peutConfigurer={peutConfigurer} /> : null}
        {onglet === 'demandes' ? <OngletDemandes peutConfigurer={peutConfigurer} /> : null}
        {onglet === 'registre' ? <OngletRegistre /> : null}
        {/* `HRP-130`, `CA-5` — l'extraction assistée s'active ici : c'est une
            décision sur la circulation des données, pas un réglage de compétences. */}
        {onglet === 'extraction' ? <OngletExtraction peutConfigurer={peutConfigurer} /> : null}
        {/* `HRP-131`, `CA-7` — les synthèses de rapports, même écran, autre fournisseur. */}
        {onglet === 'synthese' ? (
          <OngletExtraction
            peutConfigurer={peutConfigurer}
            chemin="/rapports/synthese/politique"
            espace="synthese"
          />
        ) : null}
      </div>
    </div>
  );
}
