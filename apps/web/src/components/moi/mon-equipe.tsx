'use client';

import type { MembreEquipe, MonEquipe } from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { Avatar } from '@/components/common/avatar';
import { useRessource } from '@/components/common/ressources';
import { Badge } from '@/components/ui/badge';

/**
 * Mon équipe — écran `EMP-ESP-003` (HRP-071, `EXI-ESP-03`).
 *
 * Trois décisions le structurent.
 *
 * **Deux sections, pas une liste fondue** (`CA-2`) : être le pair de
 * quelqu'un et être son responsable n'appellent ni le même regard ni les
 * mêmes gestes. Les sections sont déclarées même vides, et c'est l'écran qui
 * le dit — une section qui disparaîtrait laisserait croire à une panne
 * plutôt qu'à une absence de collaborateurs.
 *
 * **Le repli est expliqué, pas subi** (`CA-5`) : sans manager, la liste est
 * celle du département, et le message le dit avant la liste. L'afficher
 * sans un mot laisserait croire que ces gens sont des collègues directs.
 *
 * **L'absence est un mot, pas une couleur** (`CA-4`) : « Absent(e) » se lit
 * par un lecteur d'écran comme à l'œil, et ne dit ni le type ni le motif
 * (`RG-CON-05`, non paramétrable). La présence est dite aussi, faute de quoi
 * une colonne à moitié vide se lirait comme une donnée manquante.
 */
export function MonEquipeEcran(): React.JSX.Element {
  const t = useTranslations('monEquipe');
  const tErreurs = useTranslations('erreurs');
  const equipe = useRessource<MonEquipe>('/moi/equipe', 0);

  if (equipe.chargement) return <p role="status">{t('chargement')}</p>;

  if (!equipe.valeur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {tErreurs(equipe.erreur ?? 'INTERNAL_ERROR')}
      </p>
    );
  }

  const mienne = equipe.valeur;

  return (
    <div className="space-y-6">
      {mienne.repli === 'DEPARTEMENT' ? (
        <p className="text-muted-foreground text-sm">
          {t('repli', { departement: mienne.departement ?? t('sansDepartement') })}
        </p>
      ) : null}

      {mienne.manager ? <Section titre={t('sections.manager')} membres={[mienne.manager]} /> : null}

      <Section
        titre={mienne.repli === 'DEPARTEMENT' ? t('sections.departement') : t('sections.collegues')}
        membres={mienne.collegues}
        vide={t('colleguesVides')}
      />

      {/* `CA-2` — la section n'apparaît que pour qui encadre : la montrer
          vide à tout le monde ferait poser la question à chacun. */}
      {mienne.collaborateurs.length > 0 ? (
        <Section titre={t('sections.collaborateurs')} membres={mienne.collaborateurs} />
      ) : null}

      <Link className="text-sm underline" href="/moi">
        {t('retour')}
      </Link>
    </div>
  );
}

function Section({
  titre,
  membres,
  vide,
}: {
  titre: string;
  membres: readonly MembreEquipe[];
  vide?: string;
}): React.JSX.Element {
  const t = useTranslations('monEquipe');
  const identifiant = `equipe-${titre.replace(/\s+/g, '-').toLowerCase()}`;

  return (
    <section aria-labelledby={identifiant} className="space-y-2">
      <h2 id={identifiant} className="text-sm font-semibold">
        {titre}
      </h2>

      {membres.length === 0 ? (
        <p className="text-muted-foreground text-sm">{vide}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {membres.map((membre) => (
            <li
              key={membre.employeId}
              className="border-border-soft bg-card shadow-card flex items-start gap-3 rounded-xl border p-4 text-sm"
            >
              <Avatar nom={membre.nom} />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block font-medium">{membre.nom}</span>
                <span className="text-muted-foreground block">{membre.poste}</span>
                <a
                  className="text-primary block truncate hover:underline"
                  href={`mailto:${membre.emailPro}`}
                >
                  {membre.emailPro}
                </a>
              </span>
              <Badge ton={membre.absent ? 'attente' : 'succes'}>
                {membre.absent ? t('absent') : t('present')}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
