'use client';

import { nomDuPays, type EmployeFiche, type MesInformations } from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { formatDate } from '@/lib/format';

/**
 * Écran `EMP-ESP-002` — mes informations (HRP-070).
 *
 * **Consultation seulement** : l'employé lit son dossier, les RH le modifient.
 * Il n'existe aucun endpoint d'écriture derrière cet écran, donc aucun champ
 * de saisie dessus — une liste, et non un formulaire grisé.
 */
export function MesInformationsEcran(): React.JSX.Element {
  const t = useTranslations('mesInformations');
  const tErreurs = useTranslations('erreurs');
  const mien = useRessource<MesInformations<EmployeFiche>>('/moi/informations', 0);

  if (mien.chargement) return <p role="status">{t('chargement')}</p>;

  if (!mien.valeur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {tErreurs(mien.erreur ?? 'INTERNAL_ERROR')}
      </p>
    );
  }

  const donnees = mien.valeur;

  return (
    <div className="space-y-6">
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {donnees.sections
          // Les champs propres à l'entreprise ont été retirés du produit.
          .filter((section) => section.id !== 'personnalises')
          .map((section) => (
            <section
              key={section.id}
              aria-labelledby={`section-${section.id}`}
              className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
            >
              <h2 id={`section-${section.id}`} className="font-semibold">
                {t(`sections.${section.id}`)}
              </h2>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                {section.champs.map(({ cle }) => (
                  <div key={cle}>
                    <dt className="text-muted-foreground text-xs">{t(`champs.${cle}`)}</dt>
                    <dd className="font-medium break-words">
                      {valeurDe(cle, donnees, t) || (
                        <span className="text-muted-foreground font-normal">{t('sansValeur')}</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
      </div>

      <Link className="text-sm underline" href="/moi">
        {t('retour')}
      </Link>
    </div>
  );
}

/**
 * Les rattachements viennent du bloc `rattachements` : le dossier ne porte que
 * des identifiants, qui n'apprendraient rien à leur titulaire.
 */
function valeurDe(
  cle: string,
  { employe, rattachements }: MesInformations<EmployeFiche>,
  t: (cle: string) => string,
): string {
  const rattachement = (rattachements as unknown as Record<string, string | null>)[cle];
  if (rattachement !== undefined) return rattachement ?? '';

  switch (cle) {
    case 'statut':
      return t(`statuts.${employe.statut.toLowerCase()}`);
    case 'genre':
      return employe.genre ? t(`genres.${employe.genre.toLowerCase()}`) : '';
    case 'pays':
      return employe.pays ? nomDuPays(employe.pays) : '';
    case 'dateEmbauche':
      return formatDate(employe.dateEmbauche);
    case 'dateNaissance':
      return employe.dateNaissance ? formatDate(employe.dateNaissance) : '';
    default: {
      const valeur = (employe as unknown as Record<string, unknown>)[cle];
      return valeur === null || valeur === undefined ? '' : String(valeur);
    }
  }
}
