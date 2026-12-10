'use client';

import {
  BORNES_POLITIQUE_MOBILITE,
  EMPLOYE_STATUTS,
  PERMISSIONS,
  REFUS_POLITIQUE_MOBILITE,
  type EmployeStatut,
  type PolitiqueMobiliteFiche,
  type PolitiqueMobiliteInterne,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api';

/**
 * Politique « interne d'abord » — écran `CFG-POS-001` (`HRP-113`,
 * `EXI-POS-08`).
 *
 * Quatre décisions portent cet écran.
 *
 * **Rien ne s'enregistre sans que la portée soit dite** (`HRP-057`,
 * `HRP-098`, `HRP-099`) : le bandeau rappelle qu'une version nouvelle ne
 * s'applique **qu'aux postes ouverts ensuite** — les recrutements en cours
 * gardent la leur (`CA-5`). Sans cette phrase, resserrer un critère
 * passerait pour un geste rétroactif, et c'est exactement la question qu'une
 * contestation vient poser.
 *
 * **La lecture seule n'est pas un second rendu** (`HRP-077`, `HRP-082`,
 * `HRP-091`, promesse tenue une sixième fois) : ce sont les mêmes champs,
 * désactivés — un écran de consultation écrit à part aurait fini par ne pas
 * montrer les mêmes réglages que celui de la saisie.
 *
 * **L'activation du critère de performance se confirme, et la confirmation
 * est nommée** (`CA-4`, `HRP-098`) : la case dit ce qu'elle engage — lier la
 * mobilité à la note — et le **serveur l'exige** de toute façon (`HRP-087`),
 * une case cochée dans un formulaire disparaissant au premier appel direct à
 * l'API. Seule l'**activation** se confirme : refermer le critère ne met
 * personne en danger.
 *
 * **L'absence de politique est une politique** (`HRP-067`, `HRP-110`,
 * `HRP-112`) : tant qu'aucune version n'a été votée, l'écran affiche le
 * défaut du produit **en le disant**, plutôt que de montrer des champs vides
 * qui laisseraient croire que rien ne s'applique (`HRP-099`, les six
 * catégories montrées réglées ou non).
 */
export function PolitiqueMobilite(): React.JSX.Element {
  const t = useTranslations('politiqueMobilite');
  const tStatuts = useTranslations('employes.statuts');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.POSTES_POLITIQUE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const fiche = useRessource<PolitiqueMobiliteFiche>('/postes/politique-mobilite', version);

  if (fiche.erreur) return <p role="alert">{tErreurs(fiche.erreur)}</p>;
  if (!fiche.valeur) return <p>{t('chargement')}</p>;

  return (
    <Formulaire
      key={`${String(fiche.valeur.version ?? 0)}`}
      fiche={fiche.valeur}
      peutConfigurer={peutConfigurer}
      onEnregistre={() => setVersion((n) => n + 1)}
      t={t}
      tStatuts={tStatuts}
      tErreurs={tErreurs}
    />
  );
}

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

/**
 * Le formulaire proprement dit.
 *
 * Son état naît d'une **clé de remontage** (`key`) et non d'un effet de
 * synchronisation (`HRP-039`, même règle) : un effet aurait écrasé la saisie
 * en cours au premier rechargement de la fiche.
 */
function Formulaire({
  fiche,
  peutConfigurer,
  onEnregistre,
  t,
  tStatuts,
  tErreurs,
}: {
  fiche: PolitiqueMobiliteFiche;
  peutConfigurer: boolean;
  onEnregistre: () => void;
  t: Traduire;
  tStatuts: Traduire;
  tErreurs: Traduire;
}): React.JSX.Element {
  const [etat, setEtat] = React.useState<PolitiqueMobiliteInterne>(fiche.politique);
  const [confirme, setConfirme] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  // L'activation se **déduit de l'avant**, exactement comme le serveur
  // (`HRP-098`, le diff se calcule sur l'état en base) : cocher puis
  // décocher ne doit pas redemander une confirmation.
  const activation = etat.scoreMinimalActif && !fiche.politique.scoreMinimalActif;

  const modifier = (champs: Partial<PolitiqueMobiliteInterne>): void => {
    setEtat((precedent) => ({ ...precedent, ...champs }));
  };

  const enregistrer = (evenement: React.FormEvent): void => {
    evenement.preventDefault();
    setErreur(null);
    setEnCours(true);

    apiFetch<PolitiqueMobiliteFiche>('/postes/politique-mobilite', {
      method: 'PUT',
      body: {
        politique: { ...etat, statutsEligibles: [...etat.statutsEligibles] },
        ...(activation ? { confirmationScoreMinimal: confirme } : {}),
      },
    })
      .then(() => {
        setConfirme(false);
        onEnregistre();
      })
      .catch((cause: unknown) => {
        setErreur(
          cause instanceof ApiError ? (cause.details?.[0]?.rule ?? cause.code) : 'INTERNAL_ERROR',
        );
      })
      .finally(() => setEnCours(false));
  };

  const desactive = !peutConfigurer || enCours;

  return (
    <form className="space-y-8" onSubmit={enregistrer}>
      {/* La portée d'une nouvelle version, dite avant la saisie (`CA-5`). */}
      <p className="border-border bg-muted/40 rounded-md border p-3 text-sm">{t('portee')}</p>

      {fiche.parDefaut ? (
        <p className="text-muted-foreground text-sm">{t('parDefaut')}</p>
      ) : (
        <p className="text-muted-foreground text-sm">
          {t('versionEnVigueur', { version: fiche.version ?? 0 })}
        </p>
      )}

      {!peutConfigurer ? (
        <p className="text-muted-foreground text-sm">{t('lectureSeule')}</p>
      ) : null}

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('fenetre.titre')}</h2>
        <p className="text-muted-foreground text-sm">{t('fenetre.explication')}</p>

        <FormField
          id="fenetreInterneJours"
          label={t('fenetre.jours')}
          hint={t('fenetre.joursAide', { max: BORNES_POLITIQUE_MOBILITE.fenetreInterneJoursMax })}
        >
          <Input
            type="number"
            min={1}
            max={BORNES_POLITIQUE_MOBILITE.fenetreInterneJoursMax}
            disabled={desactive || etat.fenetreInterneJours === null}
            value={etat.fenetreInterneJours ?? ''}
            onChange={(evenement) => {
              modifier({ fenetreInterneJours: Number(evenement.target.value) });
            }}
          />
        </FormField>

        <Case
          id="sansFenetre"
          label={t('fenetre.sans')}
          hint={t('fenetre.sansAide')}
          disabled={desactive}
          checked={etat.fenetreInterneJours === null}
          onChange={(coche) => {
            modifier({ fenetreInterneJours: coche ? null : 7 });
          }}
        />

        <Case
          id="parallelismeAutorise"
          label={t('fenetre.parallelisme')}
          hint={t('fenetre.parallelismeAide')}
          disabled={desactive}
          checked={etat.parallelismeAutorise}
          onChange={(coche) => {
            modifier({ parallelismeAutorise: coche });
          }}
        />
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('eligibilite.titre')}</h2>

        <FormField
          id="ancienneteMinEntrepriseMois"
          label={t('eligibilite.ancienneteEntreprise')}
          hint={t('eligibilite.ancienneteAide')}
        >
          <Input
            type="number"
            min={0}
            max={BORNES_POLITIQUE_MOBILITE.ancienneteMoisMax}
            disabled={desactive}
            value={etat.ancienneteMinEntrepriseMois}
            onChange={(evenement) => {
              modifier({ ancienneteMinEntrepriseMois: Number(evenement.target.value) });
            }}
          />
        </FormField>

        <FormField
          id="ancienneteMinPosteMois"
          label={t('eligibilite.anciennetePoste')}
          hint={t('eligibilite.anciennetePosteAide')}
        >
          <Input
            type="number"
            min={0}
            max={BORNES_POLITIQUE_MOBILITE.ancienneteMoisMax}
            disabled={desactive}
            value={etat.ancienneteMinPosteMois}
            onChange={(evenement) => {
              modifier({ ancienneteMinPosteMois: Number(evenement.target.value) });
            }}
          />
        </FormField>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('eligibilite.statuts')}</legend>
          <p className="text-muted-foreground text-sm">{t('eligibilite.statutsAide')}</p>
          {EMPLOYE_STATUTS.map((statut) => (
            <Case
              key={statut}
              id={`statut-${statut}`}
              label={tStatuts(statut.toLowerCase())}
              disabled={desactive}
              checked={etat.statutsEligibles.includes(statut)}
              onChange={(coche) => {
                modifier({ statutsEligibles: basculer(etat.statutsEligibles, statut, coche) });
              }}
            />
          ))}
        </fieldset>
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('performance.titre')}</h2>
        {/* `RG-POS-02` : la note aide, elle ne décide pas. L'avertissement
            est rendu sans condition — un avertissement qu'on peut fermer est
            un avertissement qu'on ferme (`HRP-111`). */}
        <p className="border-border bg-muted/40 rounded-md border p-3 text-sm">
          {t('performance.avertissement')}
        </p>

        <Case
          id="scoreMinimalActif"
          label={t('performance.actif')}
          hint={t('performance.actifAide')}
          disabled={desactive}
          checked={etat.scoreMinimalActif}
          onChange={(coche) => {
            modifier({
              scoreMinimalActif: coche,
              scoreMinimalDixiemes: coche ? (etat.scoreMinimalDixiemes ?? 600) : null,
            });
          }}
        />

        {etat.scoreMinimalActif ? (
          <FormField
            id="scoreMinimalDixiemes"
            label={t('performance.seuil')}
            hint={t('performance.seuilAide')}
          >
            <Input
              type="number"
              min={0}
              max={100}
              step={0.1}
              disabled={desactive}
              value={(etat.scoreMinimalDixiemes ?? 0) / 10}
              onChange={(evenement) => {
                modifier({
                  scoreMinimalDixiemes: Math.round(Number(evenement.target.value) * 10),
                });
              }}
            />
          </FormField>
        ) : null}

        {activation ? (
          <Case
            id="confirmationScoreMinimal"
            label={t('performance.confirmation')}
            hint={t('performance.confirmationAide')}
            disabled={desactive}
            checked={confirme}
            onChange={setConfirme}
          />
        ) : null}
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('manager.titre')}</h2>
        <FormField
          id="delaiInformationManagerJours"
          label={t('manager.delai')}
          hint={t('manager.delaiAide')}
        >
          <Input
            type="number"
            min={0}
            max={BORNES_POLITIQUE_MOBILITE.delaiInformationManagerJoursMax}
            disabled={desactive}
            value={etat.delaiInformationManagerJours}
            onChange={(evenement) => {
              modifier({ delaiInformationManagerJours: Number(evenement.target.value) });
            }}
          />
        </FormField>
      </section>

      {erreur !== null ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur === REFUS_POLITIQUE_MOBILITE.CONFIRMATION_SCORE_REQUISE
            ? t('performance.confirmationManquante')
            : erreur === REFUS_POLITIQUE_MOBILITE.SEUIL_INCOHERENT
              ? t('performance.seuilManquant')
              : tErreurs(erreur)}
        </p>
      ) : null}

      {peutConfigurer ? (
        <Button type="submit" disabled={enCours}>
          {t('enregistrer')}
        </Button>
      ) : null}
    </form>
  );
}

/**
 * Une case à cocher avec son libellé et sa mention.
 *
 * Écrite ici plutôt que dans `ui/` : c'est une case de formulaire ordinaire,
 * et la promouvoir en primitive demanderait de décider de son API pour tout
 * le produit — une décision que cet écran n'a pas à prendre.
 */
function Case({
  id,
  label,
  hint,
  disabled,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  disabled: boolean;
  checked: boolean;
  onChange: (coche: boolean) => void;
}): React.JSX.Element {
  const aide = hint === undefined ? undefined : `${id}-aide`;

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="checkbox"
          className="size-4"
          disabled={disabled}
          checked={checked}
          aria-describedby={aide}
          onChange={(evenement) => {
            onChange(evenement.target.checked);
          }}
        />
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
      </div>
      {hint === undefined ? null : (
        <p id={aide} className="text-muted-foreground ml-6 text-sm">
          {hint}
        </p>
      )}
    </div>
  );
}

function basculer(
  statuts: readonly EmployeStatut[],
  statut: EmployeStatut,
  coche: boolean,
): readonly EmployeStatut[] {
  if (coche) return statuts.includes(statut) ? statuts : [...statuts, statut];
  return statuts.filter((candidat) => candidat !== statut);
}
