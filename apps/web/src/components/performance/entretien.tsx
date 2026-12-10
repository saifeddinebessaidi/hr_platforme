'use client';

import {
  LIBELLE_ACTION_MAX,
  NOTES_ENTRETIEN_MAX,
  STATUTS_ACTION,
  type ActionDeveloppement,
  type EntretienLu,
  type StatutAction,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { apiFetch, ApiError } from '@/lib/api';

/**
 * Entretien et plan de développement — écran `PERF-MTG-001` (HRP-091).
 *
 * Quatre décisions le portent.
 *
 * **Un seul composant pour les deux côtés** (`HRP-077`, `HRP-082`, promesse
 * tenue une cinquième fois) : le manager et l'évalué lisent exactement la
 * même pièce, et la lecture seule n'est pas un second rendu — ce sont les
 * mêmes champs, désactivés. Deux composants auraient fini par ne pas
 * montrer les mêmes notes, ce que `CA-2` interdit précisément.
 *
 * **Le droit d'écrire vient du serveur** (`peutSaisir`), jamais d'une règle
 * rejouée ici : rejouée, elle serait la première lue et la seconde à
 * décider (`HRP-069`, `HRP-070`).
 *
 * **Aucun espace de notes privées**, et ce n'est pas un réglage : il
 * n'existe aucun champ où en écrire. Une asymétrie que le cadrage exclut ne
 * se tient pas par une case décochée (`HRP-072`, même technique).
 *
 * **Le responsable se choisit dans une liste de deux** — l'évalué ou le
 * conducteur —, parce que `CA-3` convient d'une action *entre eux* ; un
 * champ libre aurait appelé un sélecteur d'annuaire pour une population de
 * deux personnes, et le serveur refuse de toute façon (`CA-3`).
 */
export function PanneauEntretien({
  evaluationId,
  evalue,
}: {
  evaluationId: string;
  /**
   * L'évalué, pour nommer le responsable possible d'une action.
   *
   * **Absent côté évalué** : il ne saisit rien (`CA-5`), le formulaire
   * d'ajout n'est donc pas rendu, et l'exiger aurait fait porter à
   * `MonEvaluation` un champ dont seul le manager se sert.
   */
  evalue?: { id: string; nom: string } | undefined;
}): React.JSX.Element {
  const t = useTranslations('entretien');
  const tErreurs = useTranslations('erreurs');

  const [donnees, setDonnees] = React.useState<EntretienLu | null>(null);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [refus, setRefus] = React.useState<string | null>(null);
  /*
   * La confirmation vit **au-dessus** du formulaire : `Notes` se remonte à
   * chaque écriture (clé de remontage), et l'y laisser l'aurait effacée au
   * moment précis où elle devait paraître.
   */
  const [enregistre, setEnregistre] = React.useState(false);

  const charger = React.useCallback(() => {
    let vivant = true;
    apiFetch<EntretienLu>(`/performance/evaluations/${evaluationId}/entretien`)
      .then((recu) => {
        if (vivant) setDonnees(recu);
      })
      .catch((cause: unknown) => {
        if (vivant) setErreur(cause instanceof ApiError ? cause.code : 'RESEAU');
      });
    return () => {
      vivant = false;
    };
  }, [evaluationId]);

  React.useEffect(() => charger(), [charger]);

  if (erreur !== null) {
    return (
      <p role="alert" className="text-destructive text-sm font-medium">
        {tErreurs(erreur)}
      </p>
    );
  }

  if (donnees === null) {
    return <p className="text-muted-foreground text-sm">{t('chargement')}</p>;
  }

  const appeler = async (
    chemin: string,
    methode: 'PUT' | 'POST' | 'PATCH',
    body: object,
  ): Promise<boolean> => {
    setRefus(null);
    try {
      const recu = await apiFetch<EntretienLu>(chemin, { method: methode, body });
      setDonnees(recu);
      return true;
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t, tErreurs));
      return false;
    }
  };

  return (
    <section aria-labelledby={`entretien-${evaluationId}`} className="space-y-4">
      <h3 id={`entretien-${evaluationId}`} className="text-base font-semibold">
        {t('titre')}
      </h3>
      {/* `CA-2` — dit une fois, en toutes lettres : ces notes sont lues par
          les deux, et personne n'a à le deviner. */}
      <p id={`entretien-partage-${evaluationId}`} className="text-muted-foreground text-sm">
        {t('partage')}
      </p>

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}

      {enregistre ? (
        <p role="status" className="text-sm font-medium">
          {t('enregistre')}
        </p>
      ) : null}

      <Notes
        key={donnees.entretien?.modifieLe ?? 'vide'}
        evaluationId={evaluationId}
        donnees={donnees}
        onModifier={() => setEnregistre(false)}
        onEnregistrer={(corps) =>
          appeler(`/performance/evaluations/${evaluationId}/entretien`, 'PUT', corps).then((ok) => {
            setEnregistre(ok);
            return ok;
          })
        }
      />

      {donnees.entretien ? (
        <Actions
          evaluationId={evaluationId}
          entretien={donnees.entretien}
          peutSaisir={donnees.peutSaisir && evalue !== undefined}
          evalue={evalue}
          onAjouter={(corps) =>
            appeler(`/performance/evaluations/${evaluationId}/entretien/actions`, 'POST', corps)
          }
          onAvancer={(actionId, statut) =>
            appeler(`/performance/evaluations/actions/${actionId}`, 'PATCH', { statut })
          }
        />
      ) : null}
    </section>
  );
}

/** `CA-1`, `CA-5` — la date et les notes ; les mêmes champs, désactivés. */
function Notes({
  evaluationId,
  donnees,
  onModifier,
  onEnregistrer,
}: {
  evaluationId: string;
  donnees: EntretienLu;
  onModifier: () => void;
  onEnregistrer: (corps: { tenuLe: string; notes: string }) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('entretien');
  const entretien = donnees.entretien;

  /*
   * L'état naît d'une **clé de remontage** et non d'un effet de
   * synchronisation, qui écraserait la frappe en cours (`HRP-039`).
   */
  const [tenuLe, setTenuLe] = React.useState(entretien?.tenuLe ?? '');
  const [notes, setNotes] = React.useState(entretien?.notes ?? '');

  const incomplet = tenuLe.trim().length === 0 || notes.trim().length === 0;

  if (!donnees.peutSaisir && entretien === null) {
    return <p className="text-sm">{t('aucun')}</p>;
  }

  return (
    <div className="space-y-3">
      <label className="block space-y-1">
        <span className="text-sm font-medium">{t('tenuLe')}</span>
        <input
          type="date"
          className="border-input rounded-md border p-2 text-sm"
          value={tenuLe}
          readOnly={!donnees.peutSaisir}
          onChange={(evenement) => {
            setTenuLe(evenement.target.value);
            onModifier();
          }}
        />
      </label>

      <label className="block space-y-1">
        <span className="text-sm font-medium">{t('notes')}</span>
        <textarea
          className="border-input w-full rounded-md border p-2 text-sm"
          rows={6}
          maxLength={NOTES_ENTRETIEN_MAX}
          value={notes}
          readOnly={!donnees.peutSaisir}
          aria-describedby={`entretien-partage-${evaluationId}`}
          onChange={(evenement) => {
            setNotes(evenement.target.value);
            onModifier();
          }}
        />
      </label>

      {donnees.peutSaisir ? (
        <Button
          type="button"
          disabled={incomplet}
          onClick={() => {
            void onEnregistrer({ tenuLe, notes: notes.trim() });
          }}
        >
          {t('enregistrer')}
        </Button>
      ) : null}

      {entretien ? (
        <p className="text-muted-foreground text-xs">
          {t('conduitPar', { nom: entretien.conduitPar.nom })}
        </p>
      ) : null}
    </div>
  );
}

/** `CA-3`, `CA-4` — les actions convenues, le retard dit par un mot. */
function Actions({
  evaluationId,
  entretien,
  peutSaisir,
  evalue,
  onAjouter,
  onAvancer,
}: {
  evaluationId: string;
  entretien: NonNullable<EntretienLu['entretien']>;
  peutSaisir: boolean;
  evalue?: { id: string; nom: string } | undefined;
  onAjouter: (corps: {
    libelle: string;
    responsableId: string;
    echeance: string;
  }) => Promise<boolean>;
  onAvancer: (actionId: string, statut: StatutAction) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('entretien');

  const [libelle, setLibelle] = React.useState('');
  const [responsableId, setResponsableId] = React.useState(evalue?.id ?? '');
  const [echeance, setEcheance] = React.useState('');

  const incomplet = libelle.trim().length === 0 || echeance.trim().length === 0;

  return (
    <section aria-labelledby={`actions-${evaluationId}`} className="space-y-3">
      <h4 id={`actions-${evaluationId}`} className="text-sm font-semibold">
        {t('actionsTitre')}
      </h4>

      {entretien.actions.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucuneAction')}</p>
      ) : (
        <ul className="space-y-2">
          {entretien.actions.map((action) => (
            <Ligne
              key={action.id}
              action={action}
              peutSaisir={peutSaisir}
              onAvancer={(statut) => onAvancer(action.id, statut)}
            />
          ))}
        </ul>
      )}

      {peutSaisir && evalue ? (
        <div className="border-border space-y-3 rounded-md border p-3">
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t('actionLibelle')}</span>
            <input
              type="text"
              className="border-input w-full rounded-md border p-2 text-sm"
              maxLength={LIBELLE_ACTION_MAX}
              value={libelle}
              onChange={(evenement) => setLibelle(evenement.target.value)}
            />
          </label>

          <label className="block space-y-1">
            <span className="text-sm font-medium">{t('actionResponsable')}</span>
            <select
              className="border-input w-full rounded-md border p-2 text-sm"
              value={responsableId}
              onChange={(evenement) => setResponsableId(evenement.target.value)}
            >
              <option value={evalue.id}>{evalue.nom}</option>
              <option value={entretien.conduitPar.id}>{entretien.conduitPar.nom}</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-sm font-medium">{t('actionEcheance')}</span>
            <input
              type="date"
              className="border-input rounded-md border p-2 text-sm"
              value={echeance}
              onChange={(evenement) => setEcheance(evenement.target.value)}
            />
          </label>

          <Button
            type="button"
            disabled={incomplet}
            onClick={() => {
              void onAjouter({ libelle: libelle.trim(), responsableId, echeance }).then((ok) => {
                if (!ok) return;
                setLibelle('');
                setEcheance('');
              });
            }}
          >
            {t('actionAjouter')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function Ligne({
  action,
  peutSaisir,
  onAvancer,
}: {
  action: ActionDeveloppement;
  peutSaisir: boolean;
  onAvancer: (statut: StatutAction) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('entretien');

  return (
    <li className="border-border flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-3">
      <span className="text-sm font-medium">{action.libelle}</span>
      <span className="text-muted-foreground text-xs">
        {t('actionResume', { nom: action.responsable.nom, echeance: action.echeance })}
      </span>
      {/* `CA-4` — le retard est **dit par un mot**, jamais par une couleur
          seule (`HRP-081`, `HRP-054`). */}
      {action.enRetard ? (
        <span className="text-destructive text-xs font-semibold">{t('enRetard')}</span>
      ) : null}
      {peutSaisir ? (
        <label className="ml-auto flex items-center gap-2">
          <span className="sr-only">{t('actionStatut', { libelle: action.libelle })}</span>
          <select
            className="border-input rounded-md border p-1 text-sm"
            value={action.statut}
            onChange={(evenement) => {
              void onAvancer(evenement.target.value as StatutAction);
            }}
          >
            {STATUTS_ACTION.map((statut) => (
              <option key={statut} value={statut}>
                {t(`statuts.${statut.toLowerCase()}`)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <span className="ml-auto text-xs font-medium">
          {t(`statuts.${action.statut.toLowerCase()}`)}
        </span>
      )}
    </li>
  );
}

/** Un refus **dit quoi faire**, et les trois n'appellent pas le même geste. */
function messageDeRefus(
  cause: unknown,
  t: (cle: string) => string,
  tErreurs: (cle: string) => string,
): string {
  if (!(cause instanceof ApiError)) return tErreurs('RESEAU');
  const regle = cause.details?.[0]?.rule;
  if (regle === 'entretien-evaluation-non-finalisee') return t('refus.nonFinalisee');
  if (regle === 'entretien-lecture-seule') return t('refus.lectureSeule');
  if (regle === 'entretien-responsable-hors-entretien') return t('refus.responsable');
  return tErreurs(cause.code);
}
