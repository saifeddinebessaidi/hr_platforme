'use client';

import { PONDERATION_TOTALE, type EvaluationLigne, type FileEvaluations } from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { Select } from '@/components/ui/select';
import { BadgeStatut } from '@/components/ui/badge';
import { dateFr, formatNumber } from '@/lib/format';

/**
 * Écran `PERF-TEAM-001` — les évaluations à réaliser (HRP-081, `EXI-PER-03`).
 *
 * Quatre décisions le portent.
 *
 * **Un appel, pas quatre** (`HRP-069`) : campagnes, campagne ouverte, lignes
 * et avancement arrivent ensemble. Les séparer aurait permis d'afficher la
 * liste sans sa progression, donc de se croire à jour.
 *
 * **Le retard vient du serveur** (`CA-3`) : l'horloge d'un poste mal réglé ne
 * décide de rien (`HRP-046`, même règle), et le recalculer ici aurait fait
 * une seconde vérité.
 *
 * **Le retard n'est pas une couleur** (`CA-3`) : c'est un **mot**, « En
 * retard », dans la ligne. Une pastille rouge seule est invisible pour qui ne
 * distingue pas les couleurs, et absente d'un lecteur d'écran.
 *
 * **L'état vide est une phrase, pas une liste vide** (`CA-6`) : un tableau
 * sans ligne se lit comme une panne de chargement.
 */
export function MesEvaluations(): React.JSX.Element {
  const t = useTranslations('evaluationsEquipe');
  const tErreurs = useTranslations('erreurs');

  const [campagneId, setCampagneId] = React.useState<string | null>(null);
  const chemin =
    campagneId === null
      ? '/performance/evaluations'
      : `/performance/evaluations?campagneId=${campagneId}`;
  const file = useRessource<FileEvaluations>(chemin, 0);

  if (file.chargement) return <p role="status">{t('chargement')}</p>;
  if (file.erreur) return <p role="alert">{tErreurs(file.erreur)}</p>;

  const valeur = file.valeur;
  if (!valeur || valeur.campagne === null) {
    return <p className="text-muted-foreground text-sm">{t('aucuneCampagne')}</p>;
  }

  return (
    <div className="space-y-6">
      {valeur.campagnes.length > 1 ? (
        <div className="space-y-1">
          <label className="block text-sm font-semibold" htmlFor="campagne">
            {t('campagne')}
          </label>
          <Select
            id="campagne"
            value={valeur.campagne.id}
            onChange={(evenement) => setCampagneId(evenement.target.value)}
          >
            {valeur.campagnes.map((campagne) => (
              <option key={campagne.id} value={campagne.id}>
                {campagne.nom}
              </option>
            ))}
          </Select>
        </div>
      ) : null}

      {/* `CA-5` — une campagne clôturée reste consultable : c'est
          l'historique du manager, et le dire évite de chercher un bouton. */}
      {valeur.campagne.statut === 'CLOTUREE' ? (
        <p role="status" className="text-sm font-medium">
          {t('cloturee')}
        </p>
      ) : null}

      <Avancement progression={valeur.progression} />

      {valeur.evaluations.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucuneEvaluation')}</p>
      ) : (
        <ul className="space-y-2">
          {valeur.evaluations.map((ligne) => (
            <Ligne key={ligne.id} ligne={ligne} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Avancement({
  progression,
}: {
  progression: FileEvaluations['progression'];
}): React.JSX.Element {
  const t = useTranslations('evaluationsEquipe');
  const texte = t('progression', {
    finalisees: progression.finalisees,
    total: progression.total,
  });

  return (
    <div className="space-y-1">
      {/* `CA-7` — la barre porte son compte **en toutes lettres** : une barre
          seule ne se lit ni au clavier ni à voix haute. */}
      <div
        role="progressbar"
        aria-label={t('progressionLabel')}
        aria-valuemin={0}
        aria-valuemax={progression.total}
        aria-valuenow={progression.finalisees}
        aria-valuetext={texte}
        className="bg-muted h-2 w-full overflow-hidden rounded-full"
      >
        <div
          className="bg-primary h-full"
          style={{
            inlineSize: `${String(progression.pourcentageCentiemes / (PONDERATION_TOTALE / 100))}%`,
          }}
        />
      </div>
      <p className="text-muted-foreground text-sm">{texte}</p>
    </div>
  );
}

/** Une copie rendue se relit, elle ne s'évalue plus. */
const A_REMPLIR: ReadonlySet<string> = new Set(['A_FAIRE', 'BROUILLON']);

function Ligne({ ligne }: { ligne: EvaluationLigne }): React.JSX.Element {
  const t = useTranslations('evaluationsEquipe');

  return (
    <li className="border-border-soft bg-card shadow-card flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
      <div className="space-y-0.5">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {ligne.nom}
          <BadgeStatut statut={ligne.statut}>
            {t(`statuts.${ligne.statut.toLowerCase()}`)}
          </BadgeStatut>
        </p>
        {ligne.poste ? <p className="text-muted-foreground text-sm">{ligne.poste}</p> : null}
        <p className="text-muted-foreground text-sm">
          {t('echeance', { date: dateFr(ligne.echeanceLe) })}
          {/* `CA-3` — un **mot**, pas une couleur. */}
          {ligne.enRetard ? (
            <span className="text-destructive ml-2 font-semibold">{t('enRetard')}</span>
          ) : null}
        </p>
        {ligne.soumiseLe ? (
          <p className="text-muted-foreground text-sm">
            {t('soumiseLe', { date: dateFr(ligne.soumiseLe) })}
            {ligne.scoreCentiemes === null
              ? null
              : ` — ${t('score', { score: formatNumber(ligne.scoreCentiemes / 100, 2) })}`}
          </p>
        ) : null}
      </div>

      {/* `HRP-082` — le lien vers l'écran de saisie. Un **lien** et non un
          bouton : il se copie, s'ouvre dans un onglet, se met en favori
          (`HRP-052`, même arbitrage). Son nom accessible porte celui du
          collaborateur, sinon quatre « Évaluer » se suivent sans se
          distinguer dans une liste de liens. */}
      <Link
        href={`/performance/evaluations/${ligne.id}`}
        className="border-border rounded-md border px-3 py-2 text-sm font-medium"
        aria-label={t('ouvrirPour', { nom: ligne.nom })}
      >
        {t(A_REMPLIR.has(ligne.statut) ? 'ouvrir' : 'consulter')}
      </Link>
    </li>
  );
}
