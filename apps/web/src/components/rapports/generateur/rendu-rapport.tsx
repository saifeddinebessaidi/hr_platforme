'use client';

import type {
  CelluleRapport,
  CodeIndicateur,
  Indicateur,
  RapportCalcule,
  ValeurComposee,
  ValeurDimension,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { formater } from '../commun';
import { dateFr } from '@/lib/format';

/**
 * Le rendu d'un rapport composé (`HRP-132`).
 *
 * **L'écran ne calcule rien** : cellules, totaux, masquage et définitions
 * viennent du serveur (`HRP-096`, même engagement) — un total recomposé au
 * navigateur serait la seconde définition que `RG-REP-01` interdit.
 *
 * **Le dessin est `aria-hidden` et la table est l'information** (`HRP-054`,
 * `HRP-094`, `HRP-096`) : barres et courbe ne portent aucune couleur en dur
 * et doublent un tableau qu'un lecteur d'écran parcourt.
 *
 * **Une valeur masquée se dit par un mot**, jamais par zéro (`CA-4`) : zéro
 * dirait « personne » là où le seuil dit « trop peu de monde ».
 *
 * **La définition de chaque indicateur est à côté de son tableau** (`CA-9`),
 * repliée dans un `<details>` natif comme sur le tableau de bord.
 */
export function RenduRapport({ rapport }: { rapport: RapportCalcule }): React.JSX.Element {
  const t = useTranslations('rapports.generateur');
  const index = React.useMemo(() => indexer(rapport), [rapport]);

  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">
        {t('entete', {
          debut: dateFr(rapport.periode.debut),
          fin: dateFr(rapport.periode.fin),
          population: rapport.population,
        })}{' '}
        {/* `CA-3` — le périmètre est celui de la porte, et il se dit. */}
        {t(`perimetre.${rapport.porte.toLowerCase()}`)}
      </p>

      {rapport.indicateursFermes.length > 0 ? (
        <p className="bg-warning-surface rounded-md p-2 text-sm">
          {t('indicateursFermes', { nombre: rapport.indicateursFermes.length })}
        </p>
      ) : null}

      {rapport.indicateurs.map((indicateur) => (
        <Bloc key={indicateur.code} rapport={rapport} index={index} indicateur={indicateur} />
      ))}
    </div>
  );
}

function Bloc({
  rapport,
  index,
  indicateur,
}: {
  rapport: RapportCalcule;
  index: IndexCellules;
  indicateur: Indicateur;
}): React.JSX.Element {
  const celluleDe = (coordonnees: readonly ValeurDimension[]): CelluleRapport | undefined =>
    index.get(cleDe(coordonnees));
  const t = useTranslations('rapports.generateur');
  const total = valeurDe(rapport.totaux, indicateur.code);
  const [axe1, axe2] = rapport.axes;

  return (
    <section
      aria-labelledby={`bloc-${indicateur.code}`}
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
    >
      <h2 id={`bloc-${indicateur.code}`} className="text-base font-semibold">
        {indicateur.libelle}
      </h2>

      {total ? (
        <p className="text-sm">
          {t('total')} <Chiffre valeur={total} indicateur={indicateur} />
        </p>
      ) : null}

      {axe1 && !axe2 ? (
        <>
          {rapport.definition.visualisation !== 'TABLEAU' && indicateur.forme === 'VALEUR' ? (
            <Dessin
              courbe={rapport.definition.visualisation === 'COURBE'}
              valeurs={axe1.valeurs.map(
                (valeur) => valeurDe(celluleDe([valeur])?.valeurs, indicateur.code)?.valeur,
              )}
            />
          ) : null}
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">
                {t('legendeTable', { indicateur: indicateur.libelle })}
              </caption>
              <thead>
                <tr className="border-border border-b text-left">
                  <th scope="col">{t(`dimensions.${axe1.dimension.toLowerCase()}`)}</th>
                  <th scope="col">{t('population')}</th>
                  <th scope="col">{indicateur.libelle}</th>
                </tr>
              </thead>
              <tbody>
                {axe1.valeurs.map((valeur) => {
                  const cellule = celluleDe([valeur]);
                  const lue = valeurDe(cellule?.valeurs, indicateur.code);
                  return (
                    <tr key={valeur.cle ?? 'sans'} className="border-border border-b last:border-0">
                      <th scope="row" className="py-1 text-left font-normal">
                        {valeur.libelle}
                      </th>
                      <td>{cellule?.population ?? 0}</td>
                      <td>{lue ? <Chiffre valeur={lue} indicateur={indicateur} /> : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {axe1 && axe2 ? (
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">
              {t('legendeCroisee', {
                indicateur: indicateur.libelle,
                lignes: t(`dimensions.${axe1.dimension.toLowerCase()}`),
                colonnes: t(`dimensions.${axe2.dimension.toLowerCase()}`),
              })}
            </caption>
            <thead>
              <tr className="border-border border-b text-left">
                <td />
                {axe2.valeurs.map((colonne) => (
                  <th key={colonne.cle ?? 'sans'} scope="col" className="px-2">
                    {colonne.libelle}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {axe1.valeurs.map((ligne) => (
                <tr key={ligne.cle ?? 'sans'} className="border-border border-b last:border-0">
                  <th scope="row" className="py-1 text-left font-normal">
                    {ligne.libelle}
                  </th>
                  {axe2.valeurs.map((colonne) => {
                    const lue = valeurDe(celluleDe([ligne, colonne])?.valeurs, indicateur.code);
                    return (
                      <td key={colonne.cle ?? 'sans'} className="px-2">
                        {lue ? <Chiffre valeur={lue} indicateur={indicateur} /> : '—'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <details className="text-muted-foreground text-xs">
        <summary className="cursor-pointer">{t('definition')}</summary>
        <p className="pt-1">{indicateur.definition}</p>
        <p className="pt-1">{t('formule', { formule: indicateur.formule })}</p>
        <p className="pt-1">
          {indicateur.temporalite === 'PERIODE' ? t('surPeriode') : t('aCeJour')}
        </p>
      </details>
    </section>
  );
}

/** Un chiffre, ou sa répartition, ou le mot qui dit qu'il est masqué. */
function Chiffre({
  valeur,
  indicateur,
}: {
  valeur: ValeurComposee;
  indicateur: Indicateur;
}): React.JSX.Element {
  const t = useTranslations('rapports');
  if (valeur.masque) return <span className="text-muted-foreground">{t('masqueCourt')}</span>;
  if (indicateur.forme === 'SERIE') {
    return (
      <ul className="space-y-0.5 text-xs">
        {valeur.series.map((ligne) => (
          <li key={ligne.cle}>
            {t('generateur.ligneSerie', {
              libelle: ligne.libelle,
              valeur: ligne.masque ? t('masqueCourt') : formater(ligne.valeur, indicateur.unite, t),
            })}
          </li>
        ))}
      </ul>
    );
  }
  return <span className="font-semibold">{formater(valeur.valeur, indicateur.unite, t)}</span>;
}

/**
 * Barres ou courbe, **décoratives** : la table d'à côté porte l'information.
 * Les hauteurs sont relatives au maximum de la série ; une valeur masquée
 * laisse un trou plutôt qu'une barre à zéro.
 */
function Dessin({
  valeurs,
  courbe,
}: {
  valeurs: readonly (number | null | undefined)[];
  courbe: boolean;
}): React.JSX.Element {
  const maximum = Math.max(1, ...valeurs.map((v) => v ?? 0));
  if (courbe) {
    const points = valeurs
      .map((v, i) =>
        v === null || v === undefined
          ? null
          : `${String((i / Math.max(1, valeurs.length - 1)) * 100)},${String(100 - (v / maximum) * 100)}`,
      )
      .filter((p): p is string => p !== null)
      .join(' ');
    return (
      <svg
        aria-hidden="true"
        role="presentation"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="text-primary h-24 w-full"
      >
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  return (
    <div aria-hidden="true" role="presentation" className="flex h-24 items-end gap-1">
      {valeurs.map((v, i) => (
        <span
          // L'ordre est celui de l'axe, et il ne change pas entre deux rendus.
          key={i}
          className="bg-primary/70 block w-full rounded-t"
          style={{ height: `${String(Math.round(((v ?? 0) / maximum) * 100))}%` }}
        />
      ))}
    </div>
  );
}

type IndexCellules = ReadonlyMap<string, CelluleRapport>;

/** Une cellule par coordonnées, indexée une fois : trois cents `find` par rendu sinon. */
function indexer(rapport: RapportCalcule): IndexCellules {
  return new Map(rapport.cellules.map((cellule) => [cleDe(cellule.coordonnees), cellule]));
}

function cleDe(coordonnees: readonly ValeurDimension[]): string {
  return coordonnees.map((v) => `${v.dimension}:${v.cle ?? ''}`).join('|');
}

function valeurDe(
  valeurs: readonly ValeurComposee[] | undefined,
  code: CodeIndicateur,
): ValeurComposee | undefined {
  return valeurs?.find((valeur) => valeur.code === code);
}
