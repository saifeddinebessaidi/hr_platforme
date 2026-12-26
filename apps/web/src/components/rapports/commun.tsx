'use client';

import type { ResultatIndicateur, UniteIndicateur } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { dateFr, formatNumber } from '@/lib/format';

/**
 * Ce que le tableau de bord (`REP-DSH-001`) et le détail (`REP-DET-001`)
 * partagent (`HRP-096`, `HRP-097`).
 *
 * **Écrit une fois parce que les deux écrans parlent du même chiffre.** Une
 * seconde mise en forme des unités, un second diagramme ou un second filtre
 * de période auraient fini par afficher « 4,07 » d'un côté et « 4,11 » de
 * l'autre — exactement la seconde définition que `RG-REP-01` existe pour
 * empêcher (`HRP-095`), cette fois à l'écran plutôt qu'au serveur.
 */

/** L'année civile en cours : la période qu'on vient regarder par défaut. */
export function anneeCourante(): { debut: string; fin: string } {
  const annee = new Date().getUTCFullYear();
  return { debut: `${String(annee)}-01-01`, fin: `${String(annee)}-12-31` };
}

/**
 * L'unité dit comment lire l'entier — une **table déclarée**, de sorte
 * qu'une unité ajoutée demain exige qu'on décide de son affichage au lieu de
 * tomber dans un cas par défaut (`HRP-080`, `HRP-088`, même règle).
 */
export function formater(
  valeur: number | null,
  unite: UniteIndicateur,
  t: (cle: string, params?: Record<string, string | number>) => string,
): string {
  if (valeur === null) return '—';

  switch (unite) {
    case 'CENTIEMES_POURCENT':
      return t('pourcent', { valeur: formatNumber(valeur / 100) });
    case 'CENTIEMES_JOUR':
      return t('jours', { valeur: formatNumber(valeur / 100) });
    case 'CENTIEMES_DEMI_JOURNEE':
      return t('demiJournees', { valeur: formatNumber(valeur / 100) });
    case 'PERSONNES':
    case 'ABSENCES':
    case 'DOCUMENTS':
    case 'EVALUATIONS':
    case 'DEMANDES':
      return String(valeur);
  }
}

/**
 * Une répartition : un diagramme en barres, **doublé d'une table** (`CA-8`).
 *
 * Le dessin est `aria-hidden` et ne porte aucune couleur en dur — `bg-primary`
 * suit le thème, clair comme sombre. La table, elle, est annoncée : c'est
 * elle qui porte l'information (`HRP-054`, `HRP-094`).
 */
export function Serie({ indicateur }: { indicateur: ResultatIndicateur }): React.JSX.Element {
  const t = useTranslations('rapports');
  const maximum = Math.max(1, ...indicateur.series.map((ligne) => ligne.valeur ?? 0));

  return (
    <div className="space-y-2">
      <div aria-hidden="true" className="flex h-16 items-end gap-1" role="presentation">
        {indicateur.series.map((ligne) => (
          <span
            key={ligne.cle}
            className="bg-primary/70 block w-full rounded-t"
            style={{ height: `${String(Math.round(((ligne.valeur ?? 0) / maximum) * 100))}%` }}
          />
        ))}
      </div>

      <table className="w-full text-xs" id={`serie-${indicateur.code}`}>
        <caption className="sr-only">
          {t('repartition', { indicateur: indicateur.libelle })}
        </caption>
        <thead>
          <tr className="border-border border-b text-left">
            <th scope="col">{t('colonneLigne')}</th>
            <th scope="col">{t('colonneValeur')}</th>
          </tr>
        </thead>
        <tbody>
          {indicateur.series.map((ligne) => (
            <tr key={ligne.cle} className="border-border border-b last:border-0">
              <th scope="row" className="py-1 text-left font-normal">
                {ligne.libelle}
              </th>
              <td>{ligne.masque ? t('masqueCourt') : String(ligne.valeur ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * La définition, repliée (`CA-2` de `HRP-096`, `CA-1` de `HRP-097`).
 *
 * Un `<details>` natif : il se replie, s'imprime et s'annonce sans qu'on ait
 * à écrire le moindre comportement.
 */
export function Definition({
  indicateur,
  ouvert = false,
}: {
  indicateur: ResultatIndicateur;
  ouvert?: boolean;
}): React.JSX.Element {
  const t = useTranslations('rapports');

  return (
    <details className="text-muted-foreground mt-2 text-xs" open={ouvert}>
      <summary className="cursor-pointer">{t('definition')}</summary>
      <p className="pt-1">{indicateur.definition}</p>
      <p className="pt-1">{t('formule', { formule: indicateur.formule })}</p>
      <p className="pt-1">
        {indicateur.reference.type === 'PERIODE'
          ? t('surPeriode', {
              debut: dateFr(indicateur.reference.debut),
              fin: dateFr(indicateur.reference.fin),
            })
          : t('aCeJour', { date: dateFr(indicateur.reference.date) })}
      </p>
    </details>
  );
}

export function Champ({
  id,
  label,
  type,
  valeur,
  changer,
}: {
  id: string;
  label: string;
  type: string;
  valeur: string;
  changer: (valeur: string) => void;
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <label className="block text-sm font-semibold" htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        type={type}
        className="w-40"
        value={valeur}
        onChange={(evenement) => changer(evenement.target.value)}
      />
    </div>
  );
}

export function Selecteur({
  id,
  label,
  valeur,
  options,
  tous,
  changer,
}: {
  id: string;
  label: string;
  valeur: string;
  options: readonly { id: string; nom: string }[];
  tous: string;
  changer: (valeur: string) => void;
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <label className="block text-sm font-semibold" htmlFor={id}>
        {label}
      </label>
      <Select
        id={id}
        className="w-auto"
        value={valeur}
        onChange={(evenement) => changer(evenement.target.value)}
      >
        <option value="">{tous}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.nom}
          </option>
        ))}
      </Select>
    </div>
  );
}
