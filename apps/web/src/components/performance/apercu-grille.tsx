'use client';

import { valeursDeLEchelle, type EchelleLue } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import type * as React from 'react';

/** Un critère tel que la grille l'affiche — et, en saisie, le reçoit. */
export interface CritereGrille {
  /** Absent dans l'aperçu de `HRP-077`, où la grille n'est pas encore écrite. */
  id?: string | undefined;
  libelle: string;
  consigne?: string | null | undefined;
  ponderation: number;
  /** Note posée, en demi-points entiers. */
  note?: number | null | undefined;
  commentaire?: string | null | undefined;
  /** `HRP-084` — la grille autorise-t-elle d'écarter ce critère ? */
  exclusionAutorisee?: boolean | undefined;
  /** `HRP-084` — écarté comme sans objet pour cette personne. */
  nonApplicable?: boolean | undefined;
  justification?: string | null | undefined;
}

/**
 * La grille d'évaluation : aperçu **et** formulaire de saisie (HRP-077,
 * HRP-082).
 *
 * **Un seul composant pour les deux usages**, et c'est la promesse que
 * `HRP-077` avait faite : « ce composant est écrit ici dans la forme que
 * `HRP-082` reprendra, et c'est lui qui recevra les notes le jour venu ». Un
 * aperçu écrit à part aurait fini par montrer une grille que personne
 * n'évalue ainsi — le défaut qu'un aperçu doit précisément éviter. La
 * lecture seule n'est donc pas un second rendu : c'est le même, avec ses
 * champs désactivés.
 *
 * **Les paliers sont nommés** (`CA-4` de `HRP-077`) : « 3 » ne dit rien,
 * « Conforme aux attentes » dit tout. Une échelle sans libellés reste
 * lisible — les chiffres parlent —, et le composant ne montre alors que les
 * chiffres.
 *
 * **Le commentaire est sous la note, pas ailleurs** (`HRP-082`) : c'est le
 * couple qu'on relit à l'entretien, et une note sans phrase ne se discute
 * pas.
 *
 * **Un critère manquant est signalé par un mot**, et rattaché au champ par
 * `aria-describedby` — une bordure rouge seule est invisible pour qui ne
 * distingue pas les couleurs (`HRP-081`, même règle).
 */
export function ApercuGrille({
  echelle,
  criteres,
  /** `true` dans l'aperçu : les champs sont désactivés, rien ne s'y saisit. */
  lectureSeule = true,
  avecCommentaire = false,
  manquants = [],
  onNote,
  onCommentaire,
  onExclusion,
  onJustification,
  onPerteDeFocus,
}: {
  echelle: EchelleLue;
  criteres: readonly CritereGrille[];
  lectureSeule?: boolean;
  /** La saisie ajoute un commentaire par critère ; l'aperçu non. */
  avecCommentaire?: boolean;
  /** Identifiants des critères obligatoires non notés (`CA-3`). */
  manquants?: readonly string[];
  onNote?: ((critereId: string, demiPoints: number) => void) | undefined;
  onCommentaire?: ((critereId: string, texte: string) => void) | undefined;
  onExclusion?: ((critereId: string, ecarte: boolean) => void) | undefined;
  onJustification?: ((critereId: string, texte: string) => void) | undefined;
  /** L'enregistrement automatique part aussi **à la perte de focus**. */
  onPerteDeFocus?: (() => void) | undefined;
}): React.JSX.Element {
  const t = useTranslations('evaluations');
  const valeurs = valeursDeLEchelle(echelle);

  return (
    <div className="space-y-4">
      {criteres.map((critere, index) => {
        const cle = critere.id ?? `${critere.libelle}-${String(index)}`;
        const manquant = critere.id !== undefined && manquants.includes(critere.id);

        return (
          <fieldset key={cle} className="border-border space-y-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-semibold">
              {t('critereEtPoids', {
                libelle: critere.libelle,
                poids: (critere.ponderation / 100).toFixed(2),
              })}
            </legend>

            {/* La consigne est ce qui réduit l'écart d'interprétation entre
                managers : elle se lit **avant** la note, pas en infobulle. */}
            {critere.consigne ? (
              <p className="text-muted-foreground text-sm">{critere.consigne}</p>
            ) : null}

            <div
              className="flex flex-wrap gap-2"
              {...(manquant ? { 'aria-describedby': `manquant-${cle}` } : {})}
            >
              {valeurs.map((demiPoints) => {
                const libelle = echelle.libelles?.[String(demiPoints)];
                const points = demiPoints / 2;

                return (
                  <label
                    key={demiPoints}
                    className="border-border flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
                  >
                    <input
                      type="radio"
                      name={`critere-${cle}`}
                      value={demiPoints}
                      // Un critère écarté n'a pas de note : la laisser
                      // saisissable afficherait une appréciation sans effet.
                      disabled={lectureSeule || critere.nonApplicable === true}
                      checked={critere.note === demiPoints}
                      onChange={() => {
                        if (critere.id !== undefined) onNote?.(critere.id, demiPoints);
                      }}
                    />
                    <span>
                      {points}
                      {libelle ? <span className="text-muted-foreground"> — {libelle}</span> : null}
                    </span>
                  </label>
                );
              })}
            </div>

            {/* `CA-3` — un mot, pas une couleur. */}
            {manquant ? (
              <p id={`manquant-${cle}`} className="text-destructive text-sm font-medium">
                {t('critereManquant')}
              </p>
            ) : null}

            {/* `HRP-084` — écarter un critère **sans objet** : le noter 1
                pénaliserait, le noter 5 fausserait le score. La case n'existe
                que si la grille l'autorise (`CA-3`) : la proposer puis
                refuser l'écriture serait pire que de ne pas la proposer. */}
            {avecCommentaire && critere.id !== undefined && critere.exclusionAutorisee === true ? (
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={critere.nonApplicable === true}
                    disabled={lectureSeule}
                    onChange={(evenement) => {
                      if (critere.id !== undefined)
                        onExclusion?.(critere.id, evenement.target.checked);
                    }}
                  />
                  {t('nonApplicable')}
                </label>

                {/* `CA-2` — la justification est **obligatoire** : c'est elle
                    qu'on relit à l'entretien, et « n/a » n'explique rien. */}
                {critere.nonApplicable === true ? (
                  <>
                    <label className="text-sm font-medium" htmlFor={`justification-${cle}`}>
                      {t('justification')}
                    </label>
                    <textarea
                      id={`justification-${cle}`}
                      className="border-input bg-background w-full rounded-md border p-2 text-sm"
                      rows={2}
                      value={critere.justification ?? ''}
                      readOnly={lectureSeule}
                      onChange={(evenement) => {
                        if (critere.id !== undefined)
                          onJustification?.(critere.id, evenement.target.value);
                      }}
                      onBlur={() => onPerteDeFocus?.()}
                    />
                  </>
                ) : null}
              </div>
            ) : null}

            {avecCommentaire && critere.id !== undefined && critere.nonApplicable !== true ? (
              <div className="space-y-1">
                <label className="text-sm font-medium" htmlFor={`commentaire-${cle}`}>
                  {t('commentaireCritere')}
                </label>
                <textarea
                  id={`commentaire-${cle}`}
                  className="border-input bg-background w-full rounded-md border p-2 text-sm"
                  rows={2}
                  value={critere.commentaire ?? ''}
                  readOnly={lectureSeule}
                  onChange={(evenement) => {
                    if (critere.id !== undefined)
                      onCommentaire?.(critere.id, evenement.target.value);
                  }}
                  onBlur={() => onPerteDeFocus?.()}
                />
              </div>
            ) : null}
          </fieldset>
        );
      })}

      {criteres.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucunCritere')}</p>
      ) : null}
    </div>
  );
}
