'use client';

import {
  MODULES_OPTIONNELS,
  MOTIF_MIN,
  changerOffreSchema,
  changerStatutSchema,
  type EntrepriseFiche,
  type ModuleOptionnel,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { AdministrateursEntreprise } from './administrateurs-entreprise';
import { SelecteurAjout } from '@/components/common/selecteur-ajout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';
import { formatDateTime, formatNumber } from '@/lib/format';

/**
 * Écran `OPS-CMP-003` — fiche d'exploitation d'une entreprise (HRP-021).
 *
 * L'écran est bâti autour d'une idée : **suspendre n'est pas supprimer**.
 * L'avertissement le dit avant l'action, le motif est exigé pendant, et la
 * fiche montre après coup quand et pourquoi — de sorte qu'un opérateur qui
 * reprend le dossier six mois plus tard n'ait pas à deviner.
 *
 * Le motif n'est pas facultatif et n'a pas de valeur par défaut : une valeur
 * pré-remplie serait acceptée telle quelle neuf fois sur dix, et le journal
 * d'audit ne contiendrait plus que la phrase du développeur.
 */

type Formulaire = 'suspension' | 'offre' | null;

interface Reponse {
  requete: string;
  fiche?: EntrepriseFiche;
  erreur?: string;
}

interface SaisieOffre {
  maxEmployes: string;
  modulesActifs: readonly ModuleOptionnel[];
}

/** Motifs courants ; « Ajouter » en accepte un autre. */
const MOTIFS_PROPOSES = [
  'impaye',
  'demande',
  'essai',
  'regularisation',
  'offre',
  'erreur',
] as const;

export function FicheEntreprise({ id }: { id: string }): React.JSX.Element {
  const t = useTranslations('console.fiche');
  const tStatuts = useTranslations('console.entreprises.statuts');
  const tErreurs = useTranslations('erreurs');

  // Le compteur fait partie de la clé de requête : une modification réussie
  // l'incrémente, ce qui redemande la fiche au serveur plutôt que de
  // recopier localement ce qu'on croit avoir écrit.
  const [version, setVersion] = React.useState(0);
  const requete = `/console/entreprises/${id}#${String(version)}`;

  const [reponse, setReponse] = React.useState<Reponse | null>(null);
  const [formulaire, setFormulaire] = React.useState<Formulaire>(null);
  const [motif, setMotif] = React.useState('');
  const [offre, setOffre] = React.useState<SaisieOffre | null>(null);
  const [enCours, setEnCours] = React.useState(false);
  const [erreurAction, setErreurAction] = React.useState<string | null>(null);
  const [succes, setSucces] = React.useState<string | null>(null);

  React.useEffect(() => {
    const controleur = new AbortController();

    void (async () => {
      try {
        const fiche = await apiFetch<EntrepriseFiche>(`/console/entreprises/${id}`, {
          signal: controleur.signal,
        });
        setReponse({ requete, fiche });
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setReponse({ requete, erreur: messageDErreur(cause, { t, tErreurs }) });
      }
    })();

    return () => controleur.abort();
    // `t` et `tErreurs` sont stables pour une locale donnée.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, requete]);

  const chargement = reponse?.requete !== requete;
  const fiche = reponse?.requete === requete ? reponse.fiche : undefined;

  if (chargement) return <p role="status">{t('chargement')}</p>;
  if (!fiche) {
    return (
      <p
        role="alert"
        className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
      >
        {reponse?.erreur ?? tErreurs('INTERNAL_ERROR')}
      </p>
    );
  }

  const suspendue = fiche.statut !== 'ACTIVE';

  function ouvrir(cible: Exclude<Formulaire, null>, courante: EntrepriseFiche): void {
    setFormulaire(cible);
    setMotif('');
    setErreurAction(null);
    setSucces(null);
    if (cible === 'offre') {
      setOffre({
        maxEmployes: courante.offre.maxEmployes === null ? '' : String(courante.offre.maxEmployes),
        modulesActifs: courante.offre.modulesActifs,
      });
    }
  }

  function fermer(): void {
    setFormulaire(null);
    setMotif('');
    setOffre(null);
    setErreurAction(null);
  }

  async function envoyer(chemin: string, corps: object, message: string): Promise<void> {
    setEnCours(true);
    setErreurAction(null);
    try {
      await apiFetch(chemin, { method: 'PATCH', body: corps });
      setSucces(message);
      fermer();
      setVersion((precedente) => precedente + 1);
    } catch (cause) {
      setErreurAction(messageDErreur(cause, { t, tErreurs }));
    } finally {
      setEnCours(false);
    }
  }

  async function soumettreStatut(evenement: React.FormEvent): Promise<void> {
    evenement.preventDefault();

    const valide = changerStatutSchema.safeParse({
      statut: suspendue ? 'ACTIVE' : 'SUSPENDED',
      motif,
    });
    if (!valide.success) {
      setErreurAction(t('erreurSaisie'));
      return;
    }

    await envoyer(`/console/entreprises/${id}/statut`, valide.data, t('succesStatut'));
  }

  async function soumettreOffre(evenement: React.FormEvent): Promise<void> {
    evenement.preventDefault();
    if (!offre) return;

    const saisi = offre.maxEmployes.trim();
    const valide = changerOffreSchema.safeParse({
      // Champ vide = offre sans plafond, et non « zéro place » : c'est la
      // lecture naturelle d'une case laissée vide, et la seule qui ne ferme
      // pas une entreprise par inadvertance.
      maxEmployes: saisi === '' ? null : Number(saisi),
      modulesActifs: offre.modulesActifs,
      motif,
    });
    if (!valide.success) {
      setErreurAction(t('erreurSaisie'));
      return;
    }

    await envoyer(`/console/entreprises/${id}/offre`, valide.data, t('succesOffre'));
  }

  const champMotif = (
    <FormField
      id="motif"
      label={t('motif')}
      hint={t('aideMotif', { min: MOTIF_MIN })}
      required
      {...(erreurAction ? { error: erreurAction } : {})}
    >
      <SelecteurAjout
        value={motif}
        options={MOTIFS_PROPOSES.map((cle) => ({
          value: t(`motifs.${cle}`),
          label: t(`motifs.${cle}`),
        }))}
        onChange={setMotif}
        onAjouter={setMotif}
        disabled={enCours}
      />
    </FormField>
  );

  return (
    <div className="space-y-8">
      <Link href="/console/entreprises" className="text-muted-foreground text-sm underline">
        {t('retour')}
      </Link>

      {succes ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-4 py-3 text-sm">
          {succes}
        </p>
      ) : null}

      <section className="space-y-3" aria-labelledby="identite">
        <h2 id="identite" className="text-sm font-semibold">
          {t('sectionIdentite')}
        </h2>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Donnee libelle={t('nom')} valeur={fiche.nom} />
          <Donnee libelle={t('slug')} valeur={fiche.slug} />
          <Donnee libelle={t('identifiantLegal')} valeur={fiche.identifiantLegal} />
          <Donnee libelle={t('pays')} valeur={fiche.pays} />
          <Donnee libelle={t('devise')} valeur={fiche.devise} />
          <Donnee libelle={t('fuseau')} valeur={fiche.fuseau} />
          <Donnee libelle={t('creeLe')} valeur={formatDateTime(fiche.creeLe)} />
          <Donnee
            libelle={t('utilisateursActifs')}
            valeur={formatNumber(fiche.utilisateursActifs)}
          />
        </dl>
      </section>

      <AdministrateursEntreprise entrepriseId={id} />

      {/* `HRP-136`, `CA-7` : le mode d'hébergement se lit sur la fiche. */}
      <section className="space-y-3" aria-labelledby="hebergement">
        <h2 id="hebergement" className="text-sm font-semibold">
          {t('sectionHebergement')}
        </h2>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Donnee
            libelle={t('modeHebergement')}
            valeur={t(`modesHebergement.${fiche.hebergement.mode.toLowerCase()}`)}
          />
          <Donnee libelle={t('baseDediee')} valeur={fiche.hebergement.base ?? t('aucuneBase')} />
          <Donnee
            libelle={t('hebergementChangeLe')}
            valeur={
              fiche.hebergement.changeLe
                ? formatDateTime(fiche.hebergement.changeLe)
                : t('jamaisChange')
            }
          />
        </dl>
      </section>

      <section className="space-y-3" aria-labelledby="etat">
        <h2 id="etat" className="text-sm font-semibold">
          {t('sectionStatut')}
        </h2>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Donnee libelle={t('statut')} valeur={tStatuts(fiche.statut.toLowerCase())} />
          <Donnee
            libelle={t('statutChangeLe')}
            valeur={fiche.statutChangeLe ? formatDateTime(fiche.statutChangeLe) : t('aucunMotif')}
          />
          <Donnee libelle={t('motifStatut')} valeur={fiche.motifStatut ?? t('aucunMotif')} />
        </dl>

        {formulaire === 'suspension' ? (
          <form onSubmit={soumettreStatut} noValidate className="space-y-4">
            {/* L'avertissement est au-dessus du champ, pas à côté du bouton :
                il doit être lu avant qu'on écrive le motif. */}
            {!suspendue ? (
              <p
                role="note"
                className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm"
              >
                {t('avertissementSuspension')}
              </p>
            ) : null}
            {champMotif}
            <div className="flex gap-2">
              <Button type="submit" disabled={enCours}>
                {enCours ? t('enCours') : t('confirmer')}
              </Button>
              <Button type="button" variant="ghost" onClick={fermer} disabled={enCours}>
                {t('annuler')}
              </Button>
            </div>
          </form>
        ) : (
          <Button type="button" onClick={() => ouvrir('suspension', fiche)}>
            {suspendue ? t('reactiver') : t('suspendre')}
          </Button>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="offre">
        <h2 id="offre" className="text-sm font-semibold">
          {t('sectionOffre')}
        </h2>

        {formulaire === 'offre' && offre ? (
          <form onSubmit={soumettreOffre} noValidate className="space-y-4">
            <FormField
              id="maxEmployes"
              label={t('maxEmployes')}
              hint={t('aideMaxEmployes')}
              className="max-w-xs"
            >
              <Input
                name="maxEmployes"
                inputMode="numeric"
                value={offre.maxEmployes}
                onChange={(evenement) =>
                  setOffre({ ...offre, maxEmployes: evenement.target.value })
                }
                disabled={enCours}
              />
            </FormField>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('modules')}</legend>
              <p className="text-muted-foreground text-sm">{t('aideModules')}</p>
              {MODULES_OPTIONNELS.map((module) => (
                <div key={module} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id={`module-${module}`}
                    checked={offre.modulesActifs.includes(module)}
                    disabled={enCours}
                    onChange={(evenement) =>
                      setOffre({
                        ...offre,
                        modulesActifs: evenement.target.checked
                          ? [...offre.modulesActifs, module]
                          : offre.modulesActifs.filter((actif) => actif !== module),
                      })
                    }
                    className="border-input size-4 rounded border"
                  />
                  <Label htmlFor={`module-${module}`}>{t(`nomsModules.${module}`)}</Label>
                </div>
              ))}
            </fieldset>

            {champMotif}

            <div className="flex gap-2">
              <Button type="submit" disabled={enCours}>
                {enCours ? t('enCours') : t('enregistrerOffre')}
              </Button>
              <Button type="button" variant="ghost" onClick={fermer} disabled={enCours}>
                {t('annuler')}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <Donnee
                libelle={t('maxEmployes')}
                valeur={
                  fiche.offre.maxEmployes === null
                    ? t('sansPlafond')
                    : formatNumber(fiche.offre.maxEmployes)
                }
              />
              <Donnee
                libelle={t('modules')}
                valeur={fiche.offre.modulesActifs
                  .map((module) => t(`nomsModules.${module}`))
                  .join(', ')}
              />
            </dl>
            <Button type="button" variant="ghost" onClick={() => ouvrir('offre', fiche)}>
              {t('enregistrerOffre')}
            </Button>
          </>
        )}
      </section>
    </div>
  );
}

function Donnee({ libelle, valeur }: { libelle: string; valeur: string }): React.JSX.Element {
  return (
    <div className="flex flex-col">
      <dt className="text-muted-foreground">{libelle}</dt>
      <dd>{valeur}</dd>
    </div>
  );
}

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

function messageDErreur(
  cause: unknown,
  { t, tErreurs }: { t: Traduire; tErreurs: Traduire },
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  // Conflit nommé : l'entreprise a changé d'état entre l'affichage et le
  // clic — deux opérateurs sur le même dossier. Le dire vaut mieux que
  // « conflit ».
  if (cause.details?.some((detail) => detail.rule === 'deja-dans-cet-etat')) {
    return t('erreurDejaDansCetEtat');
  }
  if (cause.details?.some((detail) => detail.rule === 'entreprise-en-bascule')) {
    return t('erreurEnBascule');
  }
  if (cause.code === 'VALIDATION_FAILED') return t('erreurSaisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
