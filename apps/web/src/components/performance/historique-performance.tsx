'use client';

import {
  comparerPeriodes,
  type AvertissementComparaison,
  type ComparaisonPeriodes,
  type EtatEvolution,
  type HistoriquePerformance,
  type PeriodeEvaluee,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { Select } from '@/components/ui/select';
import { dateFr, formatNumber } from '@/lib/format';

/**
 * Écran `PERF-HIS-001` — historique de performance (HRP-094, `EXI-PER-09`).
 *
 * Cinq décisions le portent.
 *
 * **La comparaison est faite par la fonction du serveur**, littéralement :
 * l'écran importe `comparerPeriodes` de `@hrp/shared` (`HRP-082`, même
 * engagement sur `calculerScore`). Deux soustractions écrites séparément
 * auraient fini par ne pas apparier les mêmes critères, et c'est l'écran
 * qu'on aurait cru.
 *
 * **Le changement de grille se dit, il ne se devine pas** (`CA-3`) : la
 * rupture vient du serveur, elle est marquée dans le tableau **par un mot**
 * et dans la courbe par un trait interrompu — une couleur seule ne se lit ni
 * à voix haute ni en noir et blanc (`HRP-054`, `HRP-081`, même règle).
 *
 * **La courbe a une alternative tabulaire, et c'est le tableau qui est en
 * dessous** (`HRP-054`) : le graphique est décoratif au sens strict — tout
 * ce qu'il montre est lisible ligne à ligne —, d'où `aria-hidden` sur le
 * dessin et un `aria-describedby` qui nomme son équivalent.
 *
 * **Un seul composant pour les deux côtés** (`HRP-077`, `HRP-082`,
 * `HRP-091`) : le parcours d'un collaborateur et le sien sont le même
 * écran ; seule l'URL change, et le serveur a déjà retiré ce qui ne se
 * montre pas (`RG-EVA-08`).
 *
 * **Deux périodes suffisent pour comparer, et pas une de plus** : la
 * comparaison porte sur un couple choisi, non sur « toute la série », parce
 * que « où ai-je progressé » se pose entre deux dates précises.
 */
export function HistoriquePerformance({ employeId }: { employeId?: string }): React.JSX.Element {
  const t = useTranslations('historiquePerformance');
  const tErreurs = useTranslations('erreurs');

  const chemin =
    employeId === undefined
      ? '/moi/performance/historique'
      : `/performance/historique/${employeId}`;
  const historique = useRessource<HistoriquePerformance>(chemin, 0);

  if (historique.chargement) return <p role="status">{t('chargement')}</p>;
  if (historique.erreur) return <p role="alert">{tErreurs(historique.erreur)}</p>;

  const valeur = historique.valeur;
  if (!valeur || valeur.periodes.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('aucune')}</p>;
  }

  return <Parcours historique={valeur} />;
}

function Parcours({ historique }: { historique: HistoriquePerformance }): React.JSX.Element {
  const t = useTranslations('historiquePerformance');
  const periodes = historique.periodes;
  const ruptures = new Set(historique.ruptures);

  // Par défaut, les deux dernières : c'est la comparaison qu'on vient faire.
  const [avantId, setAvantId] = React.useState(
    () => periodes[periodes.length - 2]?.evaluationId ?? '',
  );
  const [apresId, setApresId] = React.useState(
    () => periodes[periodes.length - 1]?.evaluationId ?? '',
  );

  const avant = periodes.find((periode) => periode.evaluationId === avantId);
  const apres = periodes.find((periode) => periode.evaluationId === apresId);

  return (
    <div className="space-y-6">
      <Courbe periodes={periodes} ruptures={ruptures} />

      <table className="w-full text-sm" aria-describedby="historique-legende">
        <caption id="historique-legende" className="text-muted-foreground pb-2 text-left text-sm">
          {t('legende')}
        </caption>
        <thead>
          <tr className="border-border border-b text-left">
            <th scope="col" className="py-2">
              {t('colonnes.periode')}
            </th>
            <th scope="col">{t('colonnes.campagne')}</th>
            <th scope="col">{t('colonnes.evaluateur')}</th>
            <th scope="col">{t('colonnes.score')}</th>
          </tr>
        </thead>
        <tbody>
          {periodes.map((periode) => (
            <tr key={periode.evaluationId} className="border-border border-b last:border-0">
              <th scope="row" className="py-2 text-left font-medium">
                {t('periode', {
                  debut: dateFr(periode.periodeDebut),
                  fin: dateFr(periode.periodeFin),
                })}
              </th>
              <td>
                {periode.campagne}
                {/* `CA-3` — un **mot**, pas une couleur. */}
                {ruptures.has(periode.evaluationId) ? (
                  <span className="text-muted-foreground block text-xs">
                    {t('nouvelleGrille', {
                      modele: periode.modele,
                      version: periode.modeleVersion,
                    })}
                  </span>
                ) : null}
              </td>
              {/* `RG-EVA-09` — toujours rendu ; « — » dit qu'il n'y a
                  personne, et non qu'on ne le montre pas (`HRP-088`). */}
              <td>{periode.evaluateur ?? '—'}</td>
              <td>
                {t('score', {
                  score: score(periode.scoreCentiemes),
                  maximum: periode.echelleMaximum,
                  pourcentage: pourcentage(periode.pourcentageDixiemes),
                })}
                {/* `CA-6` — des critères étaient sans objet : le score ne
                    repose pas sur la grille entière. */}
                {periode.redistribue ? (
                  <span className="text-muted-foreground block text-xs">{t('redistribue')}</span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {periodes.length < 2 ? (
        <p className="text-muted-foreground text-sm">{t('uneSeulePeriode')}</p>
      ) : (
        <section className="space-y-3">
          <h3 className="text-base font-semibold">{t('comparaison.titre')}</h3>

          <div className="flex flex-wrap gap-4">
            <Selecteur
              id="historique-avant"
              label={t('comparaison.avant')}
              valeur={avantId}
              periodes={periodes}
              changer={setAvantId}
            />
            <Selecteur
              id="historique-apres"
              label={t('comparaison.apres')}
              valeur={apresId}
              periodes={periodes}
              changer={setApresId}
            />
          </div>

          {avant && apres && avant.evaluationId !== apres.evaluationId ? (
            <Comparaison comparaison={comparerPeriodes(avant, apres)} />
          ) : (
            <p className="text-muted-foreground text-sm">{t('comparaison.memePeriode')}</p>
          )}
        </section>
      )}
    </div>
  );
}

function Selecteur({
  id,
  label,
  valeur,
  periodes,
  changer,
}: {
  id: string;
  label: string;
  valeur: string;
  periodes: readonly PeriodeEvaluee[];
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
        {periodes.map((periode) => (
          <option key={periode.evaluationId} value={periode.evaluationId}>
            {periode.campagne}
          </option>
        ))}
      </Select>
    </div>
  );
}

function Comparaison({ comparaison }: { comparaison: ComparaisonPeriodes }): React.JSX.Element {
  const t = useTranslations('historiquePerformance');

  return (
    <div className="space-y-3">
      {/* `CA-3` — l'avertissement précède les chiffres : il dit comment les
          lire, le placer après reviendrait à les avoir déjà lus. */}
      {comparaison.avertissements.map((avertissement) => (
        <p
          key={avertissement}
          role="status"
          className="border-border-soft bg-card shadow-card rounded-xl border p-4 text-sm"
        >
          {t(`avertissements.${CLE_AVERTISSEMENT[avertissement]}`)}
        </p>
      ))}

      <p className="text-sm font-medium">
        {t('comparaison.ecartGlobal', {
          ecart: pourcentageSigne(comparaison.ecartPourcentageDixiemes),
        })}
      </p>

      {comparaison.criteres.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('comparaison.aucunCritereCommun')}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-border border-b text-left">
              <th scope="col" className="py-2">
                {t('comparaison.critere')}
              </th>
              <th scope="col">{t('comparaison.avant')}</th>
              <th scope="col">{t('comparaison.apres')}</th>
              <th scope="col">{t('comparaison.ecart')}</th>
            </tr>
          </thead>
          <tbody>
            {comparaison.criteres.map((critere) => (
              <tr key={critere.libelle} className="border-border border-b last:border-0">
                <th scope="row" className="py-2 text-left font-normal">
                  {critere.libelle}
                </th>
                <td>{note(critere.avantCentiemes)}</td>
                <td>{note(critere.apresCentiemes)}</td>
                <td>
                  {critere.ecartCentiemes === null
                    ? t(`etats.${CLE_ETAT[critere.etat]}`)
                    : t('comparaison.points', { ecart: noteSignee(critere.ecartCentiemes) })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* Les critères d'un seul côté : ils ne se comparent pas, et le taire
          laisserait croire que la grille n'a pas bougé (`CA-3`). */}
      {comparaison.seulementAvant.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('comparaison.seulementAvant', { criteres: comparaison.seulementAvant.join(', ') })}
        </p>
      ) : null}
      {comparaison.seulementApres.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('comparaison.seulementApres', { criteres: comparaison.seulementApres.join(', ') })}
        </p>
      ) : null}
    </div>
  );
}

const LARGEUR = 320;
const HAUTEUR = 80;

/**
 * La courbe des pourcentages, avec une **rupture** au changement de grille.
 *
 * Elle est `aria-hidden` et n'ajoute rien au tableau qui la suit : ce qui
 * est annoncé est le tableau, qui porte les mêmes chiffres. Un graphique
 * étiqueté mais illisible aurait été pire que pas de graphique (`HRP-054`).
 */
function Courbe({
  periodes,
  ruptures,
}: {
  periodes: readonly PeriodeEvaluee[];
  ruptures: ReadonlySet<string>;
}): React.JSX.Element | null {
  if (periodes.length < 2) return null;

  const pas = LARGEUR / (periodes.length - 1);
  const points = periodes.map((periode, index) => ({
    x: index * pas,
    // Le pourcentage est la seule grandeur comparable d'une grille à
    // l'autre (`HRP-094`) : c'est lui qu'on trace, jamais le score brut.
    y: HAUTEUR - (periode.pourcentageDixiemes / 1_000) * HAUTEUR,
    rupture: ruptures.has(periode.evaluationId),
  }));

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${String(LARGEUR)} ${String(HAUTEUR)}`}
      className="text-primary h-20 w-full"
      role="presentation"
    >
      {points.slice(1).map((point, index) => {
        const precedent = points[index];
        if (!precedent) return null;
        return (
          <line
            key={`${String(point.x)}-${String(point.y)}`}
            x1={precedent.x}
            y1={precedent.y}
            x2={point.x}
            y2={point.y}
            stroke="currentColor"
            strokeWidth={2}
            // La rupture : le trait s'interrompt là où la grille change.
            strokeDasharray={point.rupture ? '4 4' : undefined}
          />
        );
      })}
      {points.map((point) => (
        <circle key={`p-${String(point.x)}`} cx={point.x} cy={point.y} r={3} fill="currentColor" />
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Mise en forme
// ---------------------------------------------------------------------------

/*
 * Les clés de traduction sont en minuscules, comme toutes les autres
 * (`HRP-006`) : une **table déclarée** plutôt qu'un `toLowerCase()` sur
 * l'énuméré, pour qu'un état ajouté demain exige qu'on écrive sa phrase au
 * lieu de pointer une clé absente (`HRP-080`, `HRP-088`, même règle).
 */
const CLE_ETAT: Readonly<Record<EtatEvolution, string>> = {
  COMPARABLE: 'comparable',
  NON_NOTE: 'nonNote',
  NON_APPLICABLE: 'nonApplicable',
};

const CLE_AVERTISSEMENT: Readonly<Record<AvertissementComparaison, string>> = {
  MODELE_DIFFERENT: 'modeleDifferent',
  ECHELLE_DIFFERENTE: 'echelleDifferente',
};

/** Centièmes de point → points, deux décimales. */
function score(centiemes: number): string {
  return formatNumber(centiemes / 100, 2);
}

function note(centiemes: number | null): string {
  return centiemes === null ? '—' : formatNumber(centiemes / 100, 2);
}

function noteSignee(centiemes: number): string {
  const valeur = formatNumber(centiemes / 100, 2);
  return centiemes > 0 ? `+${valeur}` : valeur;
}

/** Dixièmes de pour cent → pour cent, une décimale. */
function pourcentage(dixiemes: number): string {
  return formatNumber(dixiemes / 10, 1);
}

function pourcentageSigne(dixiemes: number): string {
  const valeur = formatNumber(dixiemes / 10, 1);
  return dixiemes > 0 ? `+${valeur}` : valeur;
}
