'use client';

import {
  MOTIF_REOUVERTURE_MIN,
  SCORE_PAR_POINT,
  type ActionEvaluation,
  type DetailEvaluation,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ApercuGrille } from '@/components/performance/apercu-grille';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch, ApiError } from '@/lib/api';
import { dateFr, formatNumber } from '@/lib/format';

/**
 * Détail d'une évaluation, vue RH — écran `PERF-REV-002` (HRP-089).
 *
 * Quatre décisions le portent.
 *
 * **La grille est rendue par le composant de la saisie** (`ApercuGrille`, en
 * lecture seule), et non par un second affichage écrit pour les RH : relire
 * ce qu'un manager a écrit dans une autre disposition que celle où il l'a
 * écrit ferait chercher un commentaire sous un autre critère. C'est la
 * promesse de `HRP-077`, tenue une troisième fois.
 *
 * **Les boutons viennent du serveur** (`actions`, `HRP-069`) : la règle est
 * une fonction pure partagée (`actionsPourStatut`), mais c'est le serveur
 * qui l'exécute — la rejouer ici en ferait la première lue et la seconde à
 * décider. Et **une absence d'action s'explique** : un écran sans bouton et
 * sans un mot se lit comme une panne.
 *
 * **Le motif est exigé avant d'ouvrir le geste**, pas après : le champ est à
 * l'écran, le bouton reste fermé en deçà de vingt caractères
 * (`MOTIF_REOUVERTURE_MIN`), et c'est le **même seuil** que le serveur
 * applique — une case ouverte à l'écran est une case que le serveur accepte
 * (`HRP-070`, `HRP-082`, même engagement).
 *
 * **La distribution se lit sans couleur** (`HRP-054`, `HRP-081`) : chaque
 * barre porte son effectif en chiffres, la tranche de l'évaluation regardée
 * porte un **mot**, et les signaux sont des phrases — rien n'y tient à la
 * seule longueur d'une barre.
 */
export function DetailEvaluationRh({ evaluationId }: { evaluationId: string }): React.JSX.Element {
  const t = useTranslations('detailEvaluation');
  const tErreurs = useTranslations('erreurs');

  const [detail, setDetail] = React.useState<DetailEvaluation | null>(null);
  const [erreurChargement, setErreurChargement] = React.useState<string | null>(null);
  const [motif, setMotif] = React.useState('');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [fait, setFait] = React.useState<ActionEvaluation | null>(null);

  const charger = React.useCallback(() => {
    let vivant = true;
    apiFetch<DetailEvaluation>(`/performance/evaluations/${evaluationId}/detail`)
      .then((recu) => {
        if (vivant) setDetail(recu);
      })
      .catch((cause: unknown) => {
        if (vivant) setErreurChargement(cause instanceof ApiError ? cause.code : 'RESEAU');
      });
    return () => {
      vivant = false;
    };
  }, [evaluationId]);

  React.useEffect(() => charger(), [charger]);

  const agir = async (action: ActionEvaluation): Promise<void> => {
    setRefus(null);
    const chemin = action === 'FINALISER' ? 'finaliser' : 'rouvrir';

    try {
      await apiFetch(`/performance/evaluations/${evaluationId}/${chemin}`, {
        method: 'POST',
        // Finaliser n'a **aucun corps** : il n'y a rien à dire pour arrêter
        // une évaluation. Le motif n'est exigé que du pas en arrière, qui
        // défait quelque chose (`HRP-086`, `HRP-087`).
        ...(action === 'FINALISER' ? {} : { body: { motif, confirmeImpact: true } }),
      });
      setFait(action);
      setMotif('');
      charger();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t, tErreurs));
    }
  };

  if (erreurChargement !== null) {
    return (
      <p role="alert" className="text-destructive text-sm font-medium">
        {tErreurs(erreurChargement)}
      </p>
    );
  }

  if (detail === null) return <p className="text-muted-foreground text-sm">{t('chargement')}</p>;

  const motifTropCourt = motif.trim().length < MOTIF_REOUVERTURE_MIN;
  const pasEnArriere = detail.actions.actions.find((action) => action !== 'FINALISER');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{detail.employe.nom}</h1>
        <p className="text-muted-foreground text-sm">
          {[detail.employe.poste, detail.employe.departement].filter(Boolean).join(' — ')}
        </p>
        <p className="text-muted-foreground text-sm">
          {t('periode', {
            campagne: detail.campagne.nom,
            debut: dateFr(detail.campagne.periodeDebut),
            fin: dateFr(detail.campagne.periodeFin),
          })}
        </p>
        {/* `RG-EVA-09` — l'identité de l'évaluateur est **toujours** là, et
            non derrière un droit : c'est elle qui rend l'évaluation
            attribuable à quelqu'un. */}
        <p className="text-sm font-medium">
          {detail.evaluateur
            ? t('evaluateur', { nom: detail.evaluateur.nom })
            : t('evaluateurAbsent')}
        </p>
        <p className="text-sm">{t(`statuts.${detail.statut.toLowerCase()}`)}</p>
      </header>

      <Score detail={detail} />

      {fait ? (
        <p role="status" className="bg-muted rounded-md p-3 text-sm font-medium">
          {t(`confirme.${fait.toLowerCase()}`)}
        </p>
      ) : null}

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}

      <Actions
        detail={detail}
        motif={motif}
        motifTropCourt={motifTropCourt}
        pasEnArriere={pasEnArriere}
        onMotif={setMotif}
        onAction={(action) => void agir(action)}
      />

      <Distribution detail={detail} />
      <Historique detail={detail} />

      <section aria-labelledby="copie" className="space-y-3">
        <h2 id="copie" className="text-lg font-semibold">
          {t('copieTitre')}
        </h2>
        <ApercuGrille
          echelle={detail.echelle}
          lectureSeule
          avecCommentaire
          criteres={detail.criteres.map((critere) => ({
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
        <Synthese titre={t('pointsForts')} texte={detail.pointsForts} vide={t('synthese.vide')} />
        <Synthese
          titre={t('axesAmelioration')}
          texte={detail.axesAmelioration}
          vide={t('synthese.vide')}
        />
      </section>

      {detail.notes.length > 0 ? (
        <section
          aria-labelledby="notes"
          className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
        >
          <h2 id="notes" className="text-lg font-semibold">
            {t('notesTitre')}
          </h2>
          <ul className="space-y-3">
            {detail.notes.map((note) => (
              <li key={note.id} className="space-y-1">
                <p className="text-sm whitespace-pre-wrap">{note.contenu}</p>
                <p className="text-muted-foreground text-xs">
                  {t('notesSignature', {
                    auteur: note.auteur.nom,
                    date: dateFr(note.ajouteeLe),
                  })}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* `HRP-091`, `CA-2` — les notes d'entretien ne sont jamais privées,
          et « visible du manager et des RH » veut dire ici, sur l'écran
          qu'ils lisent. En lecture seule : conduire l'entretien n'est pas
          un geste de supervision (`HRP-089`). */}
      {detail.entretien ? (
        <section
          aria-labelledby="entretien"
          className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
        >
          <h2 id="entretien" className="text-lg font-semibold">
            {t('entretienTitre')}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t('entretienSignature', {
              nom: detail.entretien.conduitPar.nom,
              date: dateFr(detail.entretien.tenuLe),
            })}
          </p>
          <p className="text-sm whitespace-pre-wrap">{detail.entretien.notes}</p>
          {detail.entretien.actions.length > 0 ? (
            <ul className="space-y-1">
              {detail.entretien.actions.map((action) => (
                <li key={action.id} className="text-sm">
                  {t('entretienAction', {
                    libelle: action.libelle,
                    nom: action.responsable.nom,
                    echeance: dateFr(action.echeance),
                  })}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** `CA-1` — le score **et** son détail : c'est le chiffre qu'on vient arrêter. */
function Score({ detail }: { detail: DetailEvaluation }): React.JSX.Element {
  const t = useTranslations('detailEvaluation');
  const score = detail.score;

  return (
    <section aria-labelledby="score" className="bg-muted space-y-1 rounded-md p-4">
      <h2 id="score" className="text-sm font-semibold">
        {t('scoreTitre')}
      </h2>
      <p className="text-lg font-semibold">
        {score.scoreCentiemes === null
          ? t('scoreAbsent')
          : t('score', {
              valeur: formatNumber(score.scoreCentiemes / SCORE_PAR_POINT, 2),
              maximum: detail.echelle.maximum,
              pourcentage: formatNumber((score.pourcentageDixiemes ?? 0) / 10, 1),
            })}
      </p>
      {score.provisoire ? <p className="text-sm">{t('scoreProvisoire')}</p> : null}
      {score.redistribue ? (
        <p className="text-sm">{t('baseRedistribuee', { base: score.baseCentiemes / 100 })}</p>
      ) : null}
    </section>
  );
}

/**
 * `CA-3`, `CA-4` — les gestes, et le motif que le pas en arrière exige.
 *
 * Le champ est **toujours visible** quand un pas en arrière est offert, et
 * non révélé après un premier clic : on écrit ce qu'on reproche avant de
 * décider de le renvoyer, pas l'inverse.
 */
function Actions({
  detail,
  motif,
  motifTropCourt,
  pasEnArriere,
  onMotif,
  onAction,
}: {
  detail: DetailEvaluation;
  motif: string;
  motifTropCourt: boolean;
  pasEnArriere: ActionEvaluation | undefined;
  onMotif: (valeur: string) => void;
  onAction: (action: ActionEvaluation) => void;
}): React.JSX.Element {
  const t = useTranslations('detailEvaluation');

  if (detail.actions.actions.length === 0) {
    // **Une absence d'action s'explique** : sans un mot, l'écran se lit comme
    // une panne, et les deux motifs n'appellent pas la même suite.
    return (
      <p role="status" className="bg-muted rounded-md p-3 text-sm">
        {t(`aucuneAction.${(detail.actions.motif ?? 'NON_SOUMISE').toLowerCase()}`)}
      </p>
    );
  }

  return (
    <section
      aria-labelledby="actions"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
    >
      <h2 id="actions" className="text-lg font-semibold">
        {t('actionsTitre')}
      </h2>

      {pasEnArriere ? (
        <div className="space-y-1">
          <label htmlFor="motif" className="text-sm font-medium">
            {t(`motifLibelle.${pasEnArriere.toLowerCase()}`)}
          </label>
          <Textarea
            id="motif"
            rows={3}
            value={motif}
            onChange={(evenement) => onMotif(evenement.target.value)}
            aria-describedby="motif-aide"
          />
          <p id="motif-aide" className="text-muted-foreground text-xs">
            {t('motifAide', { minimum: MOTIF_REOUVERTURE_MIN })}
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {detail.actions.actions.map((action) => (
          <Button
            key={action}
            type="button"
            variant={action === 'FINALISER' ? 'default' : 'outline'}
            disabled={action !== 'FINALISER' && motifTropCourt}
            onClick={() => onAction(action)}
          >
            {t(`actions.${action.toLowerCase()}`)}
          </Button>
        ))}
      </div>
    </section>
  );
}

/**
 * `CA-2` — comment cet évaluateur a noté sur cette campagne.
 *
 * **Rien ne tient à la seule couleur ni à la seule longueur d'une barre** :
 * chaque tranche porte son effectif en chiffres, et celle de l'évaluation
 * regardée porte un mot (`HRP-054`, même règle).
 */
function Distribution({ detail }: { detail: DetailEvaluation }): React.JSX.Element {
  const t = useTranslations('detailEvaluation');
  const { distribution } = detail;
  const plafond = Math.max(1, ...distribution.tranches.map((tranche) => tranche.effectif));

  return (
    <section
      aria-labelledby="distribution"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
    >
      <h2 id="distribution" className="text-lg font-semibold">
        {t('distributionTitre')}
      </h2>

      {distribution.effectif === 0 ? (
        <p className="text-muted-foreground text-sm">{t('distributionVide')}</p>
      ) : (
        <>
          <p className="text-sm">
            {t('distributionResume', {
              effectif: distribution.effectif,
              mediane: formatNumber((distribution.medianeCentiemes ?? 0) / SCORE_PAR_POINT, 2),
              minimum: formatNumber((distribution.minCentiemes ?? 0) / SCORE_PAR_POINT, 2),
              maximum: formatNumber((distribution.maxCentiemes ?? 0) / SCORE_PAR_POINT, 2),
            })}
          </p>
          <ul className="space-y-1">
            {distribution.tranches.map((tranche) => (
              <li key={tranche.point} className="flex items-center gap-2 text-sm">
                <span className="w-6 tabular-nums">{tranche.point}</span>
                <span
                  aria-hidden="true"
                  className="bg-primary/40 block h-3 rounded-sm"
                  style={{ inlineSize: `${String((tranche.effectif / plafond) * 100)}%` }}
                />
                <span className="tabular-nums">{tranche.effectif}</span>
                {tranche.point === distribution.trancheCourante ? (
                  <span className="text-xs font-semibold">{t('distributionIci')}</span>
                ) : null}
              </li>
            ))}
          </ul>
          {distribution.signaux.length > 0 ? (
            <ul className="space-y-1">
              {distribution.signaux.map((signal) => (
                <li key={signal} className="text-sm">
                  {t(`signaux.${signal.toLowerCase()}`)}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

/** `CA-7` — les périodes précédentes, chacune **avec son échelle**. */
function Historique({ detail }: { detail: DetailEvaluation }): React.JSX.Element | null {
  const t = useTranslations('detailEvaluation');
  if (detail.historique.length === 0) return null;

  return (
    <section
      aria-labelledby="historique"
      className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
    >
      <h2 id="historique" className="text-lg font-semibold">
        {t('historiqueTitre')}
      </h2>
      <ul className="space-y-1">
        {detail.historique.map((ligne) => (
          <li key={ligne.evaluationId} className="text-sm">
            {t('historiqueLigne', {
              campagne: ligne.campagne,
              valeur: formatNumber(ligne.scoreCentiemes / SCORE_PAR_POINT, 2),
              maximum: ligne.echelleMaximum,
              pourcentage: formatNumber(ligne.pourcentageDixiemes / 10, 1),
            })}
          </li>
        ))}
      </ul>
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
      <h3 className="text-sm font-semibold">{titre}</h3>
      <p className="text-sm whitespace-pre-wrap">{texte ?? vide}</p>
    </div>
  );
}

/** Un refus se lit : le code seul renverrait appeler quelqu'un. */
function messageDeRefus(
  cause: unknown,
  t: (cle: string) => string,
  tErreurs: (cle: string) => string,
): string {
  if (!(cause instanceof ApiError)) return tErreurs('RESEAU');

  const regle = cause.details?.[0]?.rule;
  if (regle === 'evaluation-deja-arretee') return t('refus.dejaArretee');
  if (regle === 'evaluation-non-soumise') return t('refus.nonSoumise');
  if (regle === 'evaluation-reouverture-sans-objet') return t('refus.rienARouvrir');
  if (regle === 'evaluation-impact-non-confirme') return t('refus.impact');
  return tErreurs(cause.code);
}
