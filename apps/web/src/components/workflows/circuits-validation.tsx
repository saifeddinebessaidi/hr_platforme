'use client';

import {
  CHAMPS_PAR_DOMAINE,
  ETAPES_MAX,
  OPERATEURS_CONDITION,
  PERMISSIONS,
  TYPES_VALIDEUR_AVEC_REFERENCE,
  TYPES_VALIDEUR_ETAPE,
  type CreerWorkflowInput,
  type OperateurCondition,
  type TypeValideurEtape,
  type WorkflowFiche,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, type Traduire } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';

/**
 * Écran `CFG-WFL-001` — circuits de validation (HRP-067, `EXI-CON-01`).
 *
 * Quatre décisions tiennent cet écran.
 *
 * **On n'édite pas un circuit, on en compose une nouvelle version** (`CA-5`).
 * L'écran part donc de la version en vigueur, la laisse modifier à l'écran,
 * et envoie **l'ensemble** — jamais un delta. Une demande en cours garde le
 * circuit qu'elle a commencé, et c'est l'absence de modification en place qui
 * le garantit, pas une précaution au moment d'écrire.
 *
 * **Les versions passées restent lisibles.** « Pourquoi cette demande
 * est-elle passée par les RH ? » se pose des mois plus tard, et la réponse
 * est dans une version que plus personne n'applique.
 *
 * **La lecture seule n'est pas bricolée à l'affichage** : elle vient d'une
 * permission distincte (`administration.workflow.consulter`), et le serveur
 * refuse l'écriture à qui ne détient pas l'autre — masquer le bouton ne
 * protège rien (`HRP-031`).
 *
 * **Les champs d'une condition viennent du domaine**, pris dans le catalogue
 * partagé : l'écran ne sait rien des congés, ce qui est précisément ce qui
 * permettra à `HRP-106` et `HRP-122` de le réutiliser.
 */

/** Une étape en cours de saisie. Un identifiant local sert de clé de rendu. */
interface EtapeSaisie {
  cle: string;
  typeValideur: TypeValideurEtape;
  valideurRef: string;
  champ: string;
  operateur: OperateurCondition;
  valeur: string;
  echeanceJours: string;
}

const DOMAINE = 'CONGES' as const;

function etapeNeuve(): EtapeSaisie {
  return {
    cle: Math.random().toString(36).slice(2),
    typeValideur: 'MANAGER',
    valideurRef: '',
    champ: '',
    operateur: 'SUP',
    valeur: '',
    echeanceJours: '',
  };
}

export function CircuitsValidation(): React.JSX.Element {
  const t = useTranslations('workflows');
  const tErreurs = useTranslations('erreurs');
  const droits = usePermissions();
  const peutConfigurer = droits.has(PERMISSIONS.ADMINISTRATION_WORKFLOW_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const versions = useListe<WorkflowFiche>('/workflows?domaine=CONGES', version);
  const [etapes, setEtapes] = React.useState<EtapeSaisie[] | null>(null);
  const [bandeau, setBandeau] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const enVigueur = versions.items.find((candidate) => candidate.enVigueur) ?? null;
  const champs = CHAMPS_PAR_DOMAINE[DOMAINE];

  /**
   * La saisie part de la version en vigueur, **recopiée** et non liée : on
   * compose une version de plus, on ne retouche pas celle qui s'applique.
   */
  function ouvrirLaComposition(): void {
    setBandeau(null);
    setEtapes(
      enVigueur && enVigueur.etapes.length > 0
        ? enVigueur.etapes.map((etape) => ({
            cle: etape.id,
            typeValideur: etape.typeValideur,
            valideurRef: etape.valideurRef ?? '',
            champ: etape.condition?.champ ?? '',
            operateur: etape.condition?.operateur ?? 'SUP',
            valeur: etape.condition ? String(etape.condition.valeur) : '',
            echeanceJours: etape.echeanceJours === null ? '' : String(etape.echeanceJours),
          }))
        : [etapeNeuve()],
    );
  }

  function modifier(cle: string, modification: Partial<EtapeSaisie>): void {
    setEtapes((precedentes) =>
      (precedentes ?? []).map((etape) =>
        etape.cle === cle ? { ...etape, ...modification } : etape,
      ),
    );
  }

  async function enregistrer(): Promise<void> {
    if (etapes === null) return;
    setEnCours(true);
    setBandeau(null);

    try {
      await apiFetch<WorkflowFiche>('/workflows', {
        method: 'POST',
        body: corpsDeLaSaisie(etapes, champs),
      });
      setEtapes(null);
      setVersion((precedent) => precedent + 1);
    } catch (cause) {
      setBandeau(phraseDeRefus(cause, t, tErreurs));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      {bandeau ? (
        <p
          role="alert"
          className="border-destructive text-destructive rounded-md border p-3 text-sm"
        >
          {bandeau}
        </p>
      ) : null}

      {versions.chargement ? <p role="status">{t('chargement')}</p> : null}

      {/* ----------------------------------------------------------------- */}
      {/* La version en vigueur                                             */}
      {/* ----------------------------------------------------------------- */}
      <section aria-labelledby="en-vigueur-titre" className="space-y-3">
        <h2 id="en-vigueur-titre" className="text-sm font-semibold">
          {t('sections.enVigueur')}
        </h2>

        {!versions.chargement && !enVigueur ? (
          // L'absence de configuration n'est pas une absence de circuit :
          // c'est le circuit par défaut, et il faut le dire.
          <p className="text-muted-foreground text-sm">{t('aucunCircuit')}</p>
        ) : null}

        {enVigueur ? <Etapes workflow={enVigueur} /> : null}

        {peutConfigurer && etapes === null ? (
          <Button type="button" onClick={ouvrirLaComposition}>
            {t('actions.nouvelleVersion')}
          </Button>
        ) : null}
      </section>

      {/* ----------------------------------------------------------------- */}
      {/* La composition d'une nouvelle version                             */}
      {/* ----------------------------------------------------------------- */}
      {etapes !== null ? (
        <form
          className="border-border space-y-4 rounded-md border p-4"
          onSubmit={(evenement) => {
            evenement.preventDefault();
            void enregistrer();
          }}
        >
          <h2 className="text-sm font-semibold">{t('sections.composition')}</h2>

          <ol className="space-y-4">
            {etapes.map((etape, index) => (
              <li key={etape.cle} className="border-border space-y-3 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">
                    {t('etape.titre', { position: index + 1 })}
                  </h3>
                  {etapes.length > 1 ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        setEtapes((precedentes) =>
                          (precedentes ?? []).filter((autre) => autre.cle !== etape.cle),
                        )
                      }
                    >
                      {t('actions.retirerEtape')}
                    </Button>
                  ) : null}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField id={`type-${etape.cle}`} label={t('etape.valideur')} required>
                    <select
                      id={`type-${etape.cle}`}
                      className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
                      value={etape.typeValideur}
                      onChange={(evenement) =>
                        modifier(etape.cle, {
                          typeValideur: evenement.target.value as TypeValideurEtape,
                          valideurRef: '',
                        })
                      }
                    >
                      {TYPES_VALIDEUR_ETAPE.map((type) => (
                        <option key={type} value={type}>
                          {t(`etape.valideurs.${type.toLowerCase()}`)}
                        </option>
                      ))}
                    </select>
                  </FormField>

                  {TYPES_VALIDEUR_AVEC_REFERENCE.includes(etape.typeValideur) ? (
                    <FormField
                      id={`ref-${etape.cle}`}
                      label={t('etape.reference')}
                      hint={t('etape.referenceAide')}
                      required
                    >
                      <input
                        id={`ref-${etape.cle}`}
                        className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
                        value={etape.valideurRef}
                        onChange={(evenement) =>
                          modifier(etape.cle, { valideurRef: evenement.target.value })
                        }
                      />
                    </FormField>
                  ) : null}

                  <FormField
                    id={`echeance-${etape.cle}`}
                    label={t('etape.echeance')}
                    hint={t('etape.echeanceAide')}
                  >
                    <input
                      id={`echeance-${etape.cle}`}
                      type="number"
                      min={1}
                      max={90}
                      className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
                      value={etape.echeanceJours}
                      onChange={(evenement) =>
                        modifier(etape.cle, { echeanceJours: evenement.target.value })
                      }
                    />
                  </FormField>
                </div>

                {/* La condition : facultative, et c'est ce qui fait qu'une
                    étape sans condition s'applique toujours. */}
                <fieldset className="grid gap-3 sm:grid-cols-3">
                  <legend className="text-muted-foreground text-xs">{t('etape.condition')}</legend>

                  <FormField id={`champ-${etape.cle}`} label={t('etape.champ')}>
                    <select
                      id={`champ-${etape.cle}`}
                      className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
                      value={etape.champ}
                      onChange={(evenement) =>
                        modifier(etape.cle, { champ: evenement.target.value })
                      }
                    >
                      <option value="">{t('etape.toujours')}</option>
                      {Object.keys(champs).map((champ) => (
                        <option key={champ} value={champ}>
                          {t(`etape.champs.${champ}`)}
                        </option>
                      ))}
                    </select>
                  </FormField>

                  <FormField id={`operateur-${etape.cle}`} label={t('etape.operateur')}>
                    <select
                      id={`operateur-${etape.cle}`}
                      className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
                      value={etape.operateur}
                      disabled={etape.champ === ''}
                      onChange={(evenement) =>
                        modifier(etape.cle, {
                          operateur: evenement.target.value as OperateurCondition,
                        })
                      }
                    >
                      {OPERATEURS_CONDITION.map((operateur) => (
                        <option key={operateur} value={operateur}>
                          {t(`etape.operateurs.${operateur.toLowerCase()}`)}
                        </option>
                      ))}
                    </select>
                  </FormField>

                  <FormField id={`valeur-${etape.cle}`} label={t('etape.valeur')}>
                    <input
                      id={`valeur-${etape.cle}`}
                      className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
                      value={etape.valeur}
                      disabled={etape.champ === ''}
                      onChange={(evenement) =>
                        modifier(etape.cle, { valeur: evenement.target.value })
                      }
                    />
                  </FormField>
                </fieldset>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap gap-2">
            {etapes.length < ETAPES_MAX ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setEtapes((precedentes) => [...(precedentes ?? []), etapeNeuve()])}
              >
                {t('actions.ajouterEtape')}
              </Button>
            ) : null}
            <Button type="submit" disabled={enCours}>
              {t('actions.enregistrer')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setEtapes(null)}>
              {t('actions.abandonner')}
            </Button>
          </div>
        </form>
      ) : null}

      {/* ----------------------------------------------------------------- */}
      {/* Les versions passées                                              */}
      {/* ----------------------------------------------------------------- */}
      {versions.items.length > 1 ? (
        <section aria-labelledby="historique-titre" className="space-y-3">
          <h2 id="historique-titre" className="text-sm font-semibold">
            {t('sections.historique')}
          </h2>
          {versions.items
            .filter((candidate) => !candidate.enVigueur)
            .map((candidate) => (
              <Etapes key={candidate.id} workflow={candidate} />
            ))}
        </section>
      ) : null}
    </div>
  );
}

/** Une version, en lecture. */
function Etapes({ workflow }: { workflow: WorkflowFiche }): React.JSX.Element {
  const t = useTranslations('workflows');

  return (
    <div className="border-border space-y-2 rounded-md border p-3">
      <p className="text-sm font-medium">
        {t('version', { version: workflow.version, le: workflow.creeLe.slice(0, 10) })}
      </p>
      <ol className="space-y-1 text-sm">
        {workflow.etapes.map((etape) => (
          <li key={etape.id}>
            {t('etape.resume', {
              position: etape.position,
              valideur:
                etape.valideurLibelle ?? t(`etape.valideurs.${etape.typeValideur.toLowerCase()}`),
            })}
            {etape.condition ? (
              <span className="text-muted-foreground">
                {' '}
                {t('etape.resumeCondition', {
                  champ: t(`etape.champs.${etape.condition.champ}`),
                  operateur: t(`etape.operateurs.${etape.condition.operateur.toLowerCase()}`),
                  valeur: String(etape.condition.valeur),
                })}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * La saisie, traduite en corps de requête.
 *
 * La **valeur d'une condition est convertie selon la nature du champ** :
 * envoyer « 10 » en texte sur un champ numérique ferait refuser la saisie
 * par le schéma, qui a raison de la refuser — mais l'utilisateur, lui, a
 * tapé un nombre.
 */
export function corpsDeLaSaisie(
  etapes: readonly EtapeSaisie[],
  champs: Readonly<Record<string, 'NOMBRE' | 'TEXTE'>>,
): CreerWorkflowInput {
  return {
    domaine: DOMAINE,
    etapes: etapes.map((etape) => ({
      typeValideur: etape.typeValideur,
      valideurRef: etape.valideurRef.trim() === '' ? null : etape.valideurRef.trim(),
      condition:
        etape.champ === ''
          ? null
          : {
              champ: etape.champ,
              operateur: etape.operateur,
              valeur: champs[etape.champ] === 'NOMBRE' ? Number(etape.valeur) : etape.valeur.trim(),
            },
      echeanceJours: etape.echeanceJours === '' ? null : Number(etape.echeanceJours),
    })),
  };
}

/**
 * Un refus en phrase française, par le **code** de la règle.
 *
 * « Conflit » ou « saisie invalide » laisserait l'administrateur recommencer
 * la même manœuvre : il faut nommer l'étape et ce qui ne va pas.
 */
export function phraseDeRefus(cause: unknown, t: Traduire, tErreurs: Traduire): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  /*
   * Les refus du schéma (`superRefine`) portent le code dans `rule` quand la
   * garde le pose, et le message d'une issue Zod sinon — c'est pourquoi on
   * regarde les deux : le code est le même des deux côtés, seul son
   * emplacement diffère.
   */
  const regle = cause.details?.[0]?.rule;

  if (typeof regle === 'string' && regle.startsWith('workflow-')) {
    return t(`erreurs.${regle.replace('workflow-', '')}`);
  }
  if (cause.code === 'VALIDATION_FAILED') return t('erreurs.saisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
