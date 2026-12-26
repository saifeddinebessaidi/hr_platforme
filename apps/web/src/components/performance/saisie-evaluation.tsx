'use client';

import {
  NOTE_COMPLEMENTAIRE_MIN,
  SCORE_PAR_POINT,
  calculerScore,
  type CritereNote,
  type FicheEvaluation,
  noteCentiemesDepuisDemiPoints,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ObjectifsDeLaPeriode } from '@/components/objectifs/objectifs';
import { ApercuGrille } from '@/components/performance/apercu-grille';
import { PanneauEntretien } from '@/components/performance/entretien';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch, ApiError } from '@/lib/api';
import { dateFr, formatNumber } from '@/lib/format';

/** `CA-2` — l'enregistrement automatique part toutes les trente secondes. */
export const PERIODE_ENREGISTREMENT_MS = 30_000;

interface Saisie {
  notes: Record<string, number | null>;
  commentaires: Record<string, string>;
  /** `HRP-084` — critères écartés comme sans objet, et leur justification. */
  exclusions: Record<string, boolean>;
  justifications: Record<string, string>;
  pointsForts: string;
  axesAmelioration: string;
}

/**
 * Espace d'évaluation du manager — écran `PERF-REV-001` (HRP-082).
 *
 * Cinq décisions le portent.
 *
 * **Le score en direct est calculé par la fonction du serveur**, pas par une
 * seconde implémentation : `calculerScore` vient de `@hrp/shared` et c'est
 * littéralement celle que `HRP-083` exécute à la soumission. `HRP-076` avait
 * posé la règle — « une seule fonction sert l'indicateur en direct et le
 * refus » —, et deux calculs séparés auraient fini par se contredire devant
 * un bouton qui refuse.
 *
 * **L'enregistrement automatique est une promesse, pas un confort** :
 * toutes les trente secondes **et** à la perte de focus d'un champ. Perdre
 * quarante minutes de rédaction sur une session expirée est le reproche que
 * ce genre d'outil ne se voit jamais pardonner.
 *
 * **L'horodatage du dernier enregistrement est affiché** (`CA-2`) : une
 * sauvegarde invisible ne rassure personne, et c'est elle qu'on regarde
 * avant de fermer l'onglet.
 *
 * **La soumission est explicite et précédée d'un récapitulatif** (`CA-4`) :
 * elle rend l'évaluation visible des RH et en ferme la saisie. Un bouton qui
 * ferait cela d'un clic serait cliqué par erreur.
 *
 * **Un conflit ne perd rien** (`CA-8`) : le serveur refuse la seconde
 * écriture, l'écran le dit, et la saisie reste à l'écran — c'est son auteur
 * qui décide quoi en faire, pas le programme.
 */
export function SaisieEvaluation({ evaluationId }: { evaluationId: string }): React.JSX.Element {
  const t = useTranslations('saisieEvaluation');
  const tErreurs = useTranslations('erreurs');

  const [fiche, setFiche] = React.useState<FicheEvaluation | null>(null);
  const [erreurChargement, setErreurChargement] = React.useState<string | null>(null);
  const [saisie, setSaisie] = React.useState<Saisie | null>(null);
  const [enregistreLe, setEnregistreLe] = React.useState<string | null>(null);
  const [refus, setRefus] = React.useState<string | null>(null);
  const [manquants, setManquants] = React.useState<readonly string[]>([]);
  const [recapitulatif, setRecapitulatif] = React.useState(false);

  // `sale` vit dans une ref et non dans l'état : le minuteur la lit sans que
  // chaque frappe le relance.
  const sale = React.useRef(false);
  const courant = React.useRef<{ fiche: FicheEvaluation | null; saisie: Saisie | null }>({
    fiche: null,
    saisie: null,
  });

  const adopter = React.useCallback((recue: FicheEvaluation) => {
    setFiche(recue);
    setSaisie({
      notes: Object.fromEntries(recue.criteres.map((c) => [c.id, c.note])),
      commentaires: Object.fromEntries(recue.criteres.map((c) => [c.id, c.commentaire ?? ''])),
      exclusions: Object.fromEntries(recue.criteres.map((c) => [c.id, c.nonApplicable])),
      justifications: Object.fromEntries(recue.criteres.map((c) => [c.id, c.justification ?? ''])),
      pointsForts: recue.pointsForts ?? '',
      axesAmelioration: recue.axesAmelioration ?? '',
    });
    sale.current = false;
  }, []);

  // La ref suit l'état **après** le rendu : l'écrire pendant le rendu rendrait
  // le composant non réentrant, et le minuteur a seulement besoin d'une valeur
  // fraîche, pas immédiate.
  React.useEffect(() => {
    courant.current = { fiche, saisie };
  });

  React.useEffect(() => {
    let vivant = true;
    apiFetch<FicheEvaluation>(`/performance/evaluations/${evaluationId}`)
      .then((recue) => {
        if (vivant) adopter(recue);
      })
      .catch((cause: unknown) => {
        if (vivant) setErreurChargement(cause instanceof ApiError ? cause.code : 'RESEAU');
      });
    return () => {
      vivant = false;
    };
  }, [evaluationId, adopter]);

  const enregistrer = React.useCallback(async (): Promise<void> => {
    const { fiche: lue, saisie: etat } = courant.current;
    if (!lue || !etat || !lue.saisie.modifiable || !sale.current) return;
    sale.current = false;

    try {
      const recue = await apiFetch<FicheEvaluation>(`/performance/evaluations/${lue.id}`, {
        method: 'PATCH',
        body: {
          version: lue.version,
          reponses: lue.criteres.map((critere) => ({
            critereId: critere.id,
            note: etat.notes[critere.id] ?? null,
            commentaire: etat.commentaires[critere.id] ?? null,
            ...(critere.exclusionAutorisee
              ? {
                  nonApplicable: etat.exclusions[critere.id] ?? false,
                  justification:
                    (etat.justifications[critere.id] ?? '') === ''
                      ? null
                      : etat.justifications[critere.id],
                }
              : {}),
          })),
          pointsForts: etat.pointsForts === '' ? null : etat.pointsForts,
          axesAmelioration: etat.axesAmelioration === '' ? null : etat.axesAmelioration,
        },
      });
      // La fiche est reprise — version, statut, échéance —, **mais pas la
      // saisie** : réadopter les champs écraserait la frappe en cours, qui a
      // pu avancer pendant l'appel (`HRP-039`, la clé de remontage plutôt
      // qu'un effet de synchronisation).
      setFiche(recue);
      setEnregistreLe(new Date().toISOString());
      setRefus(null);
    } catch (cause: unknown) {
      sale.current = true;
      setRefus(messageDeRefus(cause, t, tErreurs));
    }
  }, [t, tErreurs]);

  // `CA-2` — toutes les trente secondes. Le minuteur est posé une fois ; il
  // lit l'état par la ref, sinon chaque frappe le remonterait et il ne
  // déclencherait jamais.
  React.useEffect(() => {
    const minuteur = setInterval(() => void enregistrer(), PERIODE_ENREGISTREMENT_MS);
    return () => {
      clearInterval(minuteur);
    };
  }, [enregistrer]);

  if (erreurChargement) return <p role="alert">{tErreurs(erreurChargement)}</p>;
  // Le chargement est **dérivé** et non tenu dans un état : un drapeau de plus
  // aurait fait deux sources pour la même question.
  if (!fiche || !saisie) return <p role="status">{t('chargement')}</p>;

  const modifiable = fiche.saisie.modifiable;
  const modifier = (suite: Partial<Saisie>) => {
    sale.current = true;
    setSaisie({ ...saisie, ...suite });
  };

  const score = calculerScore(
    fiche.echelle,
    fiche.criteres.map((critere): CritereNote => ({
      critereId: critere.id,
      libelle: critere.libelle,
      ponderationCentiemes: critere.ponderation,
      obligatoire: critere.obligatoire,
      // `HRP-084` — écarté, le critère sort du dénominateur ; ce n'est pas
      // une note manquante, et le moteur les distingue.
      nonApplicable: saisie.exclusions[critere.id] ?? false,
      noteCentiemes:
        saisie.notes[critere.id] === null || saisie.notes[critere.id] === undefined
          ? null
          : noteCentiemesDepuisDemiPoints(saisie.notes[critere.id] ?? 0),
    })),
  );

  /** `CA-2` — la réponse est la fiche entière : la note arrive rangée. */
  const ajouterUneNote = async (contenu: string): Promise<boolean> => {
    try {
      const recue = await apiFetch<FicheEvaluation>(`/performance/evaluations/${fiche.id}/notes`, {
        method: 'POST',
        body: { contenu },
      });
      adopter(recue);
      setRefus(null);
      return true;
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t, tErreurs));
      return false;
    }
  };

  const soumettre = async (): Promise<void> => {
    try {
      await enregistrer();
      const recue = await apiFetch<FicheEvaluation>(
        `/performance/evaluations/${fiche.id}/soumettre`,
        { method: 'POST', body: { version: courant.current.fiche?.version ?? fiche.version } },
      );
      adopter(recue);
      setRecapitulatif(false);
      setManquants([]);
      setRefus(null);
    } catch (cause: unknown) {
      setManquants(
        cause instanceof ApiError
          ? score.criteresManquants.filter((c) => c.obligatoire).map((c) => c.critereId)
          : [],
      );
      setRecapitulatif(false);
      setRefus(messageDeRefus(cause, t, tErreurs));
    }
  };

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{fiche.employe.nom}</h1>
        <p className="text-muted-foreground text-sm">
          {[fiche.employe.poste, fiche.employe.departement].filter(Boolean).join(' — ')}
        </p>
        <p className="text-muted-foreground text-sm">
          {t('periode', {
            debut: dateFr(fiche.campagne.periodeDebut),
            fin: dateFr(fiche.campagne.periodeFin),
          })}
        </p>
        <p className="text-sm">
          {t(`statuts.${fiche.statut.toLowerCase()}`)} —{' '}
          {t('echeance', { date: dateFr(fiche.campagne.clotureLe) })}
          {fiche.enRetard ? (
            <span className="text-destructive ml-2 font-semibold">{t('enRetard')}</span>
          ) : null}
        </p>
      </header>

      {/* `CA-5`, `CA-6` — la lecture seule a trois causes et un seul rendu ;
          seul le **message** diffère, parce qu'il n'appelle pas le même
          geste : une réouverture, une prolongation, ou rien (`HRP-077`). */}
      {modifiable ? null : (
        <p role="status" className="bg-muted rounded-md p-3 text-sm font-medium">
          {t(`fermee.${(fiche.saisie.motif ?? 'SOUMISE').toLowerCase()}`)}
        </p>
      )}

      {/* `HRP-088`, `CA-3` — le brouillon repris est **annoncé et attribué**.
          Sans ce bandeau, on découvrirait des notes qu'on n'a pas écrites
          sans savoir d'où elles viennent, et la première réaction serait de
          les effacer. */}
      {fiche.brouillonDe ? (
        <p role="status" className="bg-muted rounded-md p-3 text-sm">
          {t('brouillonDe', { auteur: fiche.brouillonDe.nom })}
        </p>
      ) : null}

      <ScoreEnDirect
        scoreCentiemes={score.scoreCentiemes}
        pourcentageDixiemes={score.pourcentageDixiemes}
        maximum={fiche.echelle.maximum}
        provisoire={score.provisoire}
        redistribue={score.redistribue}
        baseCentiemes={score.baseCentiemes}
      />

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}

      {/* HRP-126, `CA-6` — les objectifs de la période, en lecture seule, à
          côté de la grille : ils éclairent la note, ils n'entrent pas dans
          le score. */}
      <ObjectifsDeLaPeriode evaluationId={evaluationId} />

      <ApercuGrille
        echelle={fiche.echelle}
        lectureSeule={!modifiable}
        avecCommentaire
        manquants={manquants}
        criteres={fiche.criteres.map((critere) => ({
          id: critere.id,
          libelle: critere.libelle,
          consigne: critere.consigne,
          ponderation: critere.ponderation,
          note: saisie.notes[critere.id] ?? null,
          commentaire: saisie.commentaires[critere.id] ?? '',
          exclusionAutorisee: critere.exclusionAutorisee,
          nonApplicable: saisie.exclusions[critere.id] ?? false,
          justification: saisie.justifications[critere.id] ?? '',
        }))}
        onNote={(critereId, demiPoints) => {
          modifier({ notes: { ...saisie.notes, [critereId]: demiPoints } });
        }}
        onCommentaire={(critereId, texte) => {
          modifier({ commentaires: { ...saisie.commentaires, [critereId]: texte } });
        }}
        onExclusion={(critereId, ecarte) => {
          // Écarter retire la note : la garder laisserait à l'écran une
          // appréciation qui n'entre plus dans le score.
          modifier({
            exclusions: { ...saisie.exclusions, [critereId]: ecarte },
            ...(ecarte ? { notes: { ...saisie.notes, [critereId]: null } } : {}),
          });
        }}
        onJustification={(critereId, texte) => {
          modifier({ justifications: { ...saisie.justifications, [critereId]: texte } });
        }}
        onPerteDeFocus={() => void enregistrer()}
      />

      <Synthese
        libelle={t('pointsForts')}
        valeur={saisie.pointsForts}
        lectureSeule={!modifiable}
        onChange={(valeur) => {
          modifier({ pointsForts: valeur });
        }}
        onBlur={() => void enregistrer()}
      />
      <Synthese
        libelle={t('axesAmelioration')}
        valeur={saisie.axesAmelioration}
        lectureSeule={!modifiable}
        onChange={(valeur) => {
          modifier({ axesAmelioration: valeur });
        }}
        onBlur={() => void enregistrer()}
      />

      {modifiable ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" onClick={() => void enregistrer()}>
            {t('enregistrer')}
          </Button>
          <Button
            type="button"
            onClick={() => {
              setRecapitulatif(true);
            }}
          >
            {t('soumettre')}
          </Button>
          {/* `CA-2` — l'horodatage : une sauvegarde invisible ne rassure
              personne, et c'est elle qu'on regarde avant de fermer. */}
          {enregistreLe ? (
            <span role="status" className="text-muted-foreground text-sm">
              {t('enregistreLe', { heure: enregistreLe.slice(11, 16) })}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* `HRP-088`, `CA-6` — les notes complémentaires s'affichent
          **distinctement** de l'évaluation, chacune avec son auteur et sa
          date : fondues dans la copie, elles auraient été lues comme
          l'appréciation de son rédacteur. */}
      {fiche.notes.length > 0 || fiche.peutAnnoter ? (
        <NotesComplementaires
          notes={fiche.notes}
          peutAnnoter={fiche.peutAnnoter}
          onAjout={ajouterUneNote}
        />
      ) : null}

      {/* `CA-4` — le récapitulatif : soumettre rend l'évaluation visible des
          RH et en ferme la saisie, ce n'est pas un geste qu'on fait d'un
          clic distrait. */}
      {recapitulatif ? (
        <section
          aria-labelledby="recapitulatif"
          className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
        >
          <h2 id="recapitulatif" className="text-lg font-semibold">
            {t('recapitulatifTitre')}
          </h2>
          <p className="text-sm">
            {t('recapitulatifScore', {
              score: formatNumber((score.scoreCentiemes ?? 0) / SCORE_PAR_POINT, 2),
              maximum: fiche.echelle.maximum,
            })}
          </p>
          <p className="text-muted-foreground text-sm">{t('recapitulatifAvertissement')}</p>
          <div className="flex flex-wrap gap-3">
            <Button type="button" onClick={() => void soumettre()}>
              {t('confirmer')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRecapitulatif(false);
              }}
            >
              {t('revenir')}
            </Button>
          </div>
        </section>
      ) : null}

      {/* `HRP-091`, `CA-1` — l'entretien n'ouvre qu'après la finalisation
          (`CA-7`), et le panneau ne s'affiche donc pas avant : une section
          qui refuserait chaque enregistrement se lirait comme une panne. */}
      {fiche.statut === 'FINALISEE' ? (
        <PanneauEntretien evaluationId={fiche.id} evalue={fiche.employe} />
      ) : null}
    </div>
  );
}

/**
 * `CA-1` — le score pondéré **et le détail du calcul**.
 *
 * Le détail n'est pas un luxe : sans lui, « 4,23 » est un chiffre qu'on
 * subit, et la première question du collaborateur à l'entretien est
 * « pourquoi ? ».
 */
function ScoreEnDirect({
  scoreCentiemes,
  pourcentageDixiemes,
  maximum,
  provisoire,
  redistribue,
  baseCentiemes,
}: {
  scoreCentiemes: number | null;
  pourcentageDixiemes: number | null;
  maximum: number;
  provisoire: boolean;
  redistribue: boolean;
  baseCentiemes: number;
}): React.JSX.Element {
  const t = useTranslations('saisieEvaluation');

  return (
    <section aria-labelledby="score" className="bg-muted space-y-1 rounded-md p-4">
      <h2 id="score" className="text-sm font-semibold">
        {t('scoreTitre')}
      </h2>
      <p role="status" className="text-2xl font-semibold">
        {scoreCentiemes === null
          ? t('scoreAbsent')
          : t('scoreSur', {
              score: formatNumber(scoreCentiemes / SCORE_PAR_POINT, 2),
              maximum,
              pourcentage: formatNumber((pourcentageDixiemes ?? 0) / 10, 1),
            })}
      </p>
      {/* `CA-6` de `HRP-083` — un score incomplet se dit, il ne se compare
          pas. */}
      {provisoire && scoreCentiemes !== null ? (
        <p className="text-muted-foreground text-sm">{t('scoreProvisoire')}</p>
      ) : null}
      {/* `CA-5` de `HRP-084` — la base de calcul diffère, et le dire est la
          condition pour que deux scores se comparent honnêtement. */}
      {redistribue ? (
        <p className="text-muted-foreground text-sm">
          {t('baseRedistribuee', { base: Math.round(baseCentiemes / 100) })}
        </p>
      ) : null}
    </section>
  );
}

/**
 * `CA-6` — les notes complémentaires, **à part** de l'évaluation.
 *
 * Une section à elle, un titre, et chaque note signée et datée. Les glisser
 * à la suite des commentaires de la grille les aurait fait passer pour
 * l'appréciation de son rédacteur, alors qu'elles disent précisément le
 * contraire : quelqu'un d'autre est arrivé depuis.
 *
 * Le formulaire n'apparaît que si le **serveur** a dit `peutAnnoter`
 * (`verdictNote`, la fonction qui refuse aussi l'écriture) : une case
 * ouverte à l'écran est une case que le serveur accepte (`HRP-070`).
 */
function NotesComplementaires({
  notes,
  peutAnnoter,
  onAjout,
}: {
  notes: FicheEvaluation['notes'];
  peutAnnoter: boolean;
  onAjout: (contenu: string) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('saisieEvaluation');
  const [contenu, setContenu] = React.useState('');
  const [envoi, setEnvoi] = React.useState(false);

  return (
    <section
      aria-labelledby="notes-complementaires"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
    >
      <h2 id="notes-complementaires" className="text-lg font-semibold">
        {t('notesTitre')}
      </h2>

      {notes.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('notesVide')}</p>
      ) : (
        <ul className="space-y-3">
          {notes.map((note) => (
            <li key={note.id} className="bg-muted rounded-md p-3 text-sm">
              <p className="whitespace-pre-wrap">{note.contenu}</p>
              <p className="text-muted-foreground mt-1 text-xs">
                {t('notesSignature', {
                  auteur: note.auteur.nom,
                  date: dateFr(note.ajouteeLe),
                })}
              </p>
            </li>
          ))}
        </ul>
      )}

      {peutAnnoter ? (
        <div className="space-y-2">
          <p className="text-muted-foreground text-sm">{t('notesIntro')}</p>
          <label className="block text-sm font-semibold" htmlFor="note-complementaire">
            {t('notesLibelle')}
          </label>
          <Textarea
            id="note-complementaire"
            rows={3}
            value={contenu}
            onChange={(evenement) => {
              setContenu(evenement.target.value);
            }}
          />
          <Button
            type="button"
            disabled={envoi || contenu.trim().length < NOTE_COMPLEMENTAIRE_MIN}
            onClick={() => {
              setEnvoi(true);
              void onAjout(contenu).then((pose) => {
                setEnvoi(false);
                if (pose) setContenu('');
              });
            }}
          >
            {t('notesAjouter')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function Synthese({
  libelle,
  valeur,
  lectureSeule,
  onChange,
  onBlur,
}: {
  libelle: string;
  valeur: string;
  lectureSeule: boolean;
  onChange: (valeur: string) => void;
  onBlur: () => void;
}): React.JSX.Element {
  const identifiant = `synthese-${libelle.replace(/\s/g, '-')}`;

  return (
    <div className="space-y-1">
      <label className="block text-sm font-semibold" htmlFor={identifiant}>
        {libelle}
      </label>
      <Textarea
        id={identifiant}
        rows={3}
        value={valeur}
        readOnly={lectureSeule}
        onChange={(evenement) => {
          onChange(evenement.target.value);
        }}
        onBlur={onBlur}
      />
    </div>
  );
}

/**
 * Traduit un refus en phrase, et **nomme le geste** qui le lève.
 *
 * « Conflit » tout court enverrait rafraîchir au hasard ; « quelqu'un a
 * enregistré ailleurs, votre saisie est encore là » dit quoi faire
 * (`HRP-062`, même exigence).
 */
function messageDeRefus(
  cause: unknown,
  t: (cle: string, params?: Record<string, string | number>) => string,
  tErreurs: (cle: string) => string,
): string {
  if (!(cause instanceof ApiError)) return tErreurs('RESEAU');

  const regle = cause.details?.[0]?.rule;
  const params = cause.details?.[0]?.params ?? {};

  switch (regle) {
    case 'evaluation-conflit':
      return t('refus.conflit');
    case 'evaluation-verrouillee':
      return t('refus.verrouillee');
    case 'evaluation-campagne-close':
      return t('refus.campagneClose');
    case 'evaluation-annulee':
      return t('refus.annulee');
    case 'evaluation-note-sans-objet':
      return t('refus.noteSansObjet');
    case 'evaluation-critere-manquant':
      return t('refus.critereManquant', {
        criteres: String(params['criteres'] ?? ''),
        nombre: Number(params['nombre'] ?? 0),
      });
    case 'note-hors-echelle':
      return t('refus.noteHorsEchelle');
    case 'evaluation-justification-requise':
      return t('refus.justificationRequise', { critere: String(params['critere'] ?? '') });
    case 'evaluation-exclusion-non-autorisee':
      return t('refus.exclusionNonAutorisee', { critere: String(params['critere'] ?? '') });
    case 'evaluation-base-non-significative':
      return t('refus.baseNonSignificative', {
        base: Number(params['base'] ?? 0),
        minimum: Number(params['minimum'] ?? 50),
      });
    default:
      return tErreurs(cause.code);
  }
}
