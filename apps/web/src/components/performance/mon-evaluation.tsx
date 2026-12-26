'use client';

import {
  COMMENTAIRE_EVALUE_MAX,
  SCORE_PAR_POINT,
  type MesEvaluations,
  type MonEvaluation,
  type MonEvaluationOuverte,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ApercuGrille } from '@/components/performance/apercu-grille';
import { PanneauEntretien } from '@/components/performance/entretien';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch, ApiError } from '@/lib/api';
import { dateFr, formatNumber } from '@/lib/format';

/**
 * Mon évaluation — écran `PERF-ME-001` (HRP-090, `RG-EVA-08`, `EXI-PER-07`).
 *
 * Cinq décisions le portent.
 *
 * **« J'ai pris connaissance », jamais « J'accepte ».** La nuance a une
 * portée juridique, et elle ne tient pas dans un commentaire : les libellés
 * de l'espace `monEvaluation` sont passés au crible de
 * `MOTS_INTERDITS_ACCORD` par un test qui se vérifie lui-même. Une phrase se
 * réécrit sans qu'on y pense, et c'est celle-là qu'on produira au litige.
 *
 * **Une évaluation fermée n'est pas une évaluation grisée** : le serveur
 * rend un objet d'une **autre forme** (`disponible: false`), sans grille,
 * sans note et sans score. Il n'y a donc rien à masquer ici, et `TST-019`
 * ne dépend d'aucune condition d'affichage (`HRP-072`, même arbitrage).
 *
 * **Chaque fermeture dit sa cause** : « pas encore finalisée », « votre
 * entreprise ne publie pas les résultats de cette campagne » et « cette
 * évaluation n'aura pas de suite » n'appellent ni la même attente ni le
 * même interlocuteur (`HRP-070`, même partage entre `RESERVE_RH` et
 * `NON_OUVERT`).
 *
 * **La grille est rendue par le composant de la saisie** (`ApercuGrille`,
 * en lecture seule) : relire ce que son manager a écrit dans une autre
 * disposition que celle où il l'a écrit ferait chercher un commentaire sous
 * un autre critère. Promesse de `HRP-077`, tenue une quatrième fois.
 *
 * **La liste est l'historique** (`CA-8`) : la plus récente en tête, les
 * précédentes à la suite. Séparer « la courante » des « anciennes » aurait
 * placé une frontière qui se déplace à chaque campagne.
 */
export function MesEvaluationsEcran(): React.JSX.Element {
  const t = useTranslations('monEvaluation');
  const tErreurs = useTranslations('erreurs');

  const [donnees, setDonnees] = React.useState<MesEvaluations | null>(null);
  const [erreur, setErreur] = React.useState<string | null>(null);

  const charger = React.useCallback(() => {
    let vivant = true;
    apiFetch<MesEvaluations>('/moi/evaluations')
      .then((recu) => {
        if (vivant) setDonnees(recu);
      })
      .catch((cause: unknown) => {
        if (vivant) setErreur(cause instanceof ApiError ? cause.code : 'RESEAU');
      });
    return () => {
      vivant = false;
    };
  }, []);

  React.useEffect(() => charger(), [charger]);

  if (erreur !== null) {
    return (
      <p role="alert" className="text-destructive text-sm font-medium">
        {tErreurs(erreur)}
      </p>
    );
  }

  if (donnees === null) return <p className="text-muted-foreground text-sm">{t('chargement')}</p>;

  if (donnees.evaluations.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('aucune')}</p>;
  }

  return (
    <div className="space-y-8">
      {donnees.evaluations.map((evaluation) =>
        evaluation.disponible ? (
          <Ouverte key={evaluation.id} evaluation={evaluation} onChange={charger} />
        ) : (
          <Fermee key={evaluation.id} evaluation={evaluation} />
        ),
      )}
    </div>
  );
}

/**
 * `CA-1`, `CA-3` — ce qu'on dit d'une évaluation qu'on ne montre pas.
 *
 * La campagne et sa période restent nommées : « votre entretien 2027 » est
 * une information, et la taire ferait croire qu'aucune évaluation n'existe.
 */
function Fermee({
  evaluation,
}: {
  evaluation: Extract<MonEvaluation, { disponible: false }>;
}): React.JSX.Element {
  const t = useTranslations('monEvaluation');

  return (
    <section
      aria-labelledby={`campagne-${evaluation.id}`}
      className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
    >
      <h2 id={`campagne-${evaluation.id}`} className="text-lg font-semibold">
        {evaluation.campagne.nom}
      </h2>
      <p className="text-muted-foreground text-sm">
        {t('periode', {
          debut: dateFr(evaluation.campagne.periodeDebut),
          fin: dateFr(evaluation.campagne.periodeFin),
        })}
      </p>
      <p className="text-sm">{t(`fermee.${motifEnCle(evaluation.motif)}`)}</p>
    </section>
  );
}

/** `CA-2` — l'évaluation finalisée, telle que son sujet la lit. */
function Ouverte({
  evaluation,
  onChange,
}: {
  evaluation: MonEvaluationOuverte;
  onChange: () => void;
}): React.JSX.Element {
  const t = useTranslations('monEvaluation');
  const tErreurs = useTranslations('erreurs');

  const [commentaire, setCommentaire] = React.useState('');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [fait, setFait] = React.useState<'PRISE_DE_CONNAISSANCE' | 'COMMENTAIRE' | null>(null);

  const envoyer = async (chemin: string, body?: object): Promise<void> => {
    setRefus(null);
    try {
      await apiFetch(`/moi/evaluations/${evaluation.id}/${chemin}`, {
        method: 'POST',
        body: body ?? {},
      });
      setFait(chemin === 'commentaire' ? 'COMMENTAIRE' : 'PRISE_DE_CONNAISSANCE');
      if (chemin === 'commentaire') setCommentaire('');
      onChange();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t, tErreurs));
    }
  };

  const score = evaluation.score;
  const commentaireVide = commentaire.trim().length === 0;

  return (
    <section
      aria-labelledby={`campagne-${evaluation.id}`}
      className="border-border-soft bg-card shadow-card space-y-6 rounded-xl border p-4"
    >
      <header className="space-y-1">
        <h2 id={`campagne-${evaluation.id}`} className="text-lg font-semibold">
          {evaluation.campagne.nom}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t('periode', {
            debut: dateFr(evaluation.campagne.periodeDebut),
            fin: dateFr(evaluation.campagne.periodeFin),
          })}
        </p>
        {/* `RG-EVA-09` — l'identité de l'évaluateur est **toujours** là. */}
        <p className="text-sm font-medium">
          {evaluation.evaluateur
            ? t('evaluateur', { nom: evaluation.evaluateur.nom })
            : t('evaluateurAbsent')}
        </p>
        <p className="text-muted-foreground text-sm">
          {t('finaliseeLe', { date: dateFr(evaluation.finaliseeLe) })}
        </p>
      </header>

      <div className="bg-muted space-y-1 rounded-md p-4">
        <h3 className="text-sm font-semibold">{t('scoreTitre')}</h3>
        <p className="text-lg font-semibold">
          {score.scoreCentiemes === null
            ? t('scoreAbsent')
            : t('score', {
                valeur: formatNumber(score.scoreCentiemes / SCORE_PAR_POINT, 2),
                maximum: evaluation.echelle.maximum,
                pourcentage: formatNumber((score.pourcentageDixiemes ?? 0) / 10, 1),
              })}
        </p>
        {score.redistribue ? (
          <p className="text-sm">{t('baseRedistribuee', { base: score.baseCentiemes / 100 })}</p>
        ) : null}
        {/* `HRP-135`, `CA-5` — dite, pas cachée : le score lu a été ajusté en séance. */}
        {score.calibration ? <p className="text-sm">{t('calibree')}</p> : null}
      </div>

      {fait ? (
        <p role="status" className="bg-muted rounded-md p-3 text-sm font-medium">
          {t(`confirme.${fait === 'COMMENTAIRE' ? 'commentaire' : 'priseDeConnaissance'}`)}
        </p>
      ) : null}

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}

      {/* `CA-4` — un accusé de lecture, et le texte le dit deux fois :
          dans le bouton, et dans la phrase qui le précède. */}
      <div className="space-y-2">
        <p className="text-sm">{t('priseDeConnaissanceAide')}</p>
        {evaluation.priseDeConnaissance ? (
          <p className="text-sm font-medium">
            {t('priseDeConnaissanceFaite', {
              date: dateFr(evaluation.priseDeConnaissance.prisLe),
            })}
          </p>
        ) : (
          <Button type="button" onClick={() => void envoyer('prise-de-connaissance')}>
            {t('priseDeConnaissanceAction')}
          </Button>
        )}
      </div>

      <section aria-labelledby={`copie-${evaluation.id}`} className="space-y-3">
        <h3 id={`copie-${evaluation.id}`} className="text-base font-semibold">
          {t('copieTitre')}
        </h3>
        <ApercuGrille
          echelle={evaluation.echelle}
          lectureSeule
          avecCommentaire
          criteres={evaluation.criteres.map((critere) => ({
            id: critere.id,
            libelle: critere.libelle,
            consigne: critere.consigne,
            ponderation: critere.ponderation,
            note: critere.note,
            commentaire: critere.commentaire ?? '',
            exclusionAutorisee: critere.exclusionAutorisee,
            nonApplicable: critere.nonApplicable,
            justification: critere.justification ?? '',
          }))}
        />
        <Synthese
          titre={t('pointsForts')}
          texte={evaluation.pointsForts}
          vide={t('syntheseVide')}
        />
        <Synthese
          titre={t('axesAmelioration')}
          texte={evaluation.axesAmelioration}
          vide={t('syntheseVide')}
        />
      </section>

      {/* `HRP-091`, `CA-2` — l'entretien se lit sous la copie, et c'est
          le **même composant** que celui du manager : deux rendus auraient
          fini par ne pas montrer les mêmes notes. */}
      <PanneauEntretien evaluationId={evaluation.id} />

      <section aria-labelledby={`reponse-${evaluation.id}`} className="space-y-2">
        <h3 id={`reponse-${evaluation.id}`} className="text-base font-semibold">
          {t('commentaireTitre')}
        </h3>
        <p className="text-muted-foreground text-sm" id={`reponse-aide-${evaluation.id}`}>
          {t('commentaireAide')}
        </p>

        {evaluation.commentaires.length > 0 ? (
          <ul className="space-y-3">
            {evaluation.commentaires.map((ligne) => (
              <li
                key={ligne.id}
                className="border-border-soft bg-card shadow-card space-y-1 rounded-xl border p-4"
              >
                <p className="text-sm whitespace-pre-wrap">{ligne.contenu}</p>
                <p className="text-muted-foreground text-xs">
                  {/* `CA-7` — un commentaire écrit sur une version
                      précédente le dit, plutôt que de paraître porter sur
                      celle qu'on a sous les yeux. */}
                  {ligne.cycle === evaluation.finaliseeLe
                    ? t('commentaireDate', { date: dateFr(ligne.ajouteLe) })
                    : t('commentaireVersionPrecedente', { date: dateFr(ligne.ajouteLe) })}
                </p>
              </li>
            ))}
          </ul>
        ) : null}

        <label className="block space-y-1">
          <span className="text-sm font-medium">{t('commentaireLibelle')}</span>
          <Textarea
            rows={4}
            maxLength={COMMENTAIRE_EVALUE_MAX}
            value={commentaire}
            aria-describedby={`reponse-aide-${evaluation.id}`}
            onChange={(evenement) => setCommentaire(evenement.target.value)}
          />
        </label>
        <Button
          type="button"
          disabled={commentaireVide}
          onClick={() => void envoyer('commentaire', { contenu: commentaire.trim() })}
        >
          {t('commentaireAction')}
        </Button>
      </section>
    </section>
  );
}

function Synthese({
  titre,
  texte,
  vide,
}: {
  titre: string;
  texte: string | null;
  vide: string;
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-semibold">{titre}</h4>
      <p className="text-sm whitespace-pre-wrap">{texte ?? vide}</p>
    </div>
  );
}

/** `NON_FINALISEE` → `nonFinalisee` : la clé i18n suit le motif, pas l'inverse. */
function motifEnCle(motif: string): string {
  return motif
    .toLowerCase()
    .replace(/_([a-z])/g, (_entier, lettre: string) => lettre.toUpperCase());
}

/**
 * Un refus **dit quoi faire**, et les deux n'appellent pas le même geste :
 * « déjà pris connaissance » se corrige en rafraîchissant, « non
 * consultable » en attendant la finalisation (`HRP-064`, même partage).
 */
function messageDeRefus(
  cause: unknown,
  t: (cle: string) => string,
  tErreurs: (cle: string) => string,
): string {
  if (!(cause instanceof ApiError)) return tErreurs('RESEAU');
  const regle = cause.details?.[0]?.rule;
  if (regle === 'evaluation-non-consultable') return t('refus.nonConsultable');
  if (regle === 'evaluation-prise-de-connaissance-faite') return t('refus.dejaPrise');
  return tErreurs(cause.code);
}
