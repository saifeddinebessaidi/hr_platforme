'use client';

import {
  CHEMIN_VUE,
  VUES_ORGANIGRAMME,
  cheminVersVue,
  lireFiltresPerdus,
  type CleFiltreOrganigramme,
  type VueOrganigramme,
} from '@hrp/shared';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type * as React from 'react';

/**
 * Bascule entre les deux vues de l'organigramme (HRP-052, `EXI-ORG-05`).
 *
 * **Des liens, pas des boutons** : la destination est une adresse — elle
 * s'ouvre dans un onglet, se copie, se met en favori. Un bouton qui pousse
 * l'URL ferait la même chose à un clic droit près, et perdrait les trois.
 *
 * La transposition elle-même n'est pas ici : elle vit dans `@hrp/shared`
 * (`cheminVersVue`), seule définition de « ce filtre devient quoi dans
 * l'autre vue », et éprouvée sans navigateur.
 *
 * Le composant porte aussi le signalement des filtres abandonnés (`CA-4`) :
 * il est le seul à être monté par les deux écrans, et le message n'avait pas
 * à être écrit deux fois.
 */
export function SelecteurVue({ vue }: { vue: VueOrganigramme }): React.JSX.Element {
  const t = useTranslations('organigramme');
  const parametres = useSearchParams();

  const perdus = lireFiltresPerdus(parametres);

  /** Le libellé du filtre, celui-là même que l'écran d'origine affichait. */
  const nommer = (cle: CleFiltreOrganigramme): string =>
    t(
      `filtres.${cle === 'siteId' ? 'site' : cle === 'departementId' ? 'departement' : cle === 'managerId' ? 'manager' : cle}`,
    );

  return (
    <div className="space-y-3">
      <nav aria-label={t('vues.libelle')} className="flex gap-2">
        {VUES_ORGANIGRAMME.map((autre) => {
          const actif = autre === vue;
          const href = actif ? CHEMIN_VUE[autre] : cheminVersVue(parametres, vue, autre).href;

          return (
            <Link
              key={autre}
              href={href}
              {...(actif ? { 'aria-current': 'page' as const } : {})}
              /*
                `HRP-054`, CA-3 — depuis l'arbre, le lien vers le tableau est
                l'**alternative tabulaire** que `NFR-ACC-01` exige. Elle
                existait déjà ; ce qui manquait, c'est de le dire. Le
                descripteur n'est posé que dans ce sens : l'inverse ne serait
                pas une alternative mais une complication.
              */
              {...(!actif && autre === 'tableau'
                ? { 'aria-describedby': 'organigramme-alternative' }
                : {})}
              className={
                actif
                  ? 'border-primary bg-primary/10 text-primary focus-visible:ring-ring rounded-md border px-3 py-1.5 text-sm font-medium focus-visible:ring-2'
                  : 'border-border hover:bg-muted focus-visible:ring-ring rounded-md border px-3 py-1.5 text-sm font-medium focus-visible:ring-2'
              }
            >
              {t(`onglets.${autre}`)}
            </Link>
          );
        })}
      </nav>

      {vue === 'arbre' ? (
        <p id="organigramme-alternative" className="text-muted-foreground text-sm">
          {t('alternativeTableau')}
        </p>
      ) : null}

      {/*
        `CA-4` — un filtre que la vue ne sait pas appliquer se dit. Une liste
        plus large que prévu, sans un mot, se lit comme un filtre oublié.
      */}
      {perdus.length > 0 ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('filtresPerdus', {
            nombre: perdus.length,
            filtres: perdus.map(nommer).join(', '),
          })}
        </p>
      ) : null}
    </div>
  );
}
