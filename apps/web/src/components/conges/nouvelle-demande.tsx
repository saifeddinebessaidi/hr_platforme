'use client';

import {
  MOTIF_MIN,
  REFUS_CONTROLE,
  REFUS_DEMANDE,
  REFUS_SOLDE,
  type ApercuDemande,
  type DemandeFiche,
  type JourDecompte,
  type RefusControle,
  type TypeCongeFiche,
} from '@hrp/shared';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';

/**
 * Écran `LEA-REQ-001` — nouvelle demande de congé (HRP-060).
 *
 * **L'aperçu est demandé au serveur, jamais calculé ici** (`CA-1`). Le
 * décompte a un auteur unique (`HRP-059`) et le solde un autre (`HRP-058`) ;
 * les refaire dans le navigateur créerait une deuxième vérité, et ce serait
 * elle que l'employé verrait au moment de décider. L'écran affiche donc
 * exactement ce que l'envoi fera — et quand il affiche « solde insuffisant »,
 * c'est le serveur qui l'a dit.
 *
 * **L'envoi reste fermé tant que l'aperçu n'a pas répondu** (`CA-3`). Pas par
 * prudence d'interface : un bouton actif avant l'aperçu permettrait d'envoyer
 * sans avoir rien vu, et l'écran ne tiendrait plus sa promesse.
 *
 * Les dates sont contrôlées **à la frappe** pour `CA-4`, et c'est le seul
 * calcul que l'écran s'autorise — comparer deux chaînes `AAAA-MM-JJ` n'est
 * pas décompter.
 */

/** Délai avant de demander l'aperçu : on ne le demande pas à chaque touche. */
const DELAI_APERCU_MS = 350;

type Moitie = 'MATIN' | 'APRES_MIDI';

interface Saisie {
  typeCongeId: string;
  debut: string;
  fin: string;
  debutDemiJournee: Moitie;
  finDemiJournee: Moitie;
  motif: string;
  motifDerogation: string;
}

const VIDE: Saisie = {
  typeCongeId: '',
  debut: '',
  fin: '',
  debutDemiJournee: 'MATIN',
  finDemiJournee: 'APRES_MIDI',
  motif: '',
  motifDerogation: '',
};

export function NouvelleDemande(): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();

  const types = useListe<TypeCongeFiche>('/conges/types', 0);
  const [saisie, setSaisie] = React.useState<Saisie>(VIDE);
  /**
   * L'aperçu **avec la période qu'il décrit**.
   *
   * La clé n'est pas une commodité : sans elle, un aperçu répondu pour une
   * période puis affiché à côté d'une autre promettrait un décompte que
   * l'envoi ne tiendrait pas. L'aperçu périmé est ainsi écarté à
   * l'affichage, et non effacé dans un effet — ce qui déclencherait un
   * rendu en cascade.
   */
  const [apercuRecu, setApercuRecu] = React.useState<{
    cle: string;
    valeur: ApercuDemande;
  } | null>(null);
  const [apercuEnCours, setApercuEnCours] = React.useState(false);
  const [bandeau, setBandeau] = React.useState<string | null>(null);
  const [envoi, setEnvoi] = React.useState(false);

  const poser = <C extends keyof Saisie>(cle: C, valeur: Saisie[C]): void =>
    setSaisie((precedent) => ({ ...precedent, [cle]: valeur }));

  /** `CA-4` — signalé **immédiatement**, sans attendre le serveur. */
  const finAvantDebut = saisie.debut !== '' && saisie.fin !== '' && saisie.fin < saisie.debut;
  const complet = saisie.typeCongeId !== '' && saisie.debut !== '' && saisie.fin !== '';

  /** La période en une chaîne : ce que l'aperçu répond, et pour quoi. */
  const cle = [
    saisie.typeCongeId,
    saisie.debut,
    saisie.fin,
    saisie.debutDemiJournee,
    saisie.finDemiJournee,
    // La dérogation change le verdict (`HRP-061`, CA-3) : l'exclure de la
    // clé ferait afficher un refus de préavis que l'envoi ne prononcerait
    // plus.
    saisie.motifDerogation.trim(),
  ].join('|');

  /*
   * L'aperçu suit la saisie, après un court délai (`CA-1`). Le nettoyage de
   * l'effet annule la demande précédente : sans lui, une réponse lente
   * arrivée après une plus récente écraserait la bonne.
   */
  React.useEffect(() => {
    if (!complet || finAvantDebut) return;

    let abandonne = false;
    const minuteur = setTimeout(() => {
      setApercuEnCours(true);
      apiFetch<ApercuDemande>('/conges/demandes/simuler', {
        method: 'POST',
        body: {
          typeCongeId: saisie.typeCongeId,
          debut: saisie.debut,
          fin: saisie.fin,
          debutDemiJournee: saisie.debutDemiJournee,
          finDemiJournee: saisie.finDemiJournee,
          ...(saisie.motifDerogation.trim().length >= MOTIF_MIN
            ? { motifDerogation: saisie.motifDerogation.trim() }
            : {}),
        },
      })
        .then((resultat) => {
          if (!abandonne) setApercuRecu({ cle, valeur: resultat });
        })
        .catch((cause: unknown) => {
          if (!abandonne) {
            setApercuRecu(null);
            setBandeau(messageDErreur(cause, t, tErreurs));
          }
        })
        .finally(() => {
          if (!abandonne) setApercuEnCours(false);
        });
    }, DELAI_APERCU_MS);

    return () => {
      abandonne = true;
      clearTimeout(minuteur);
    };
  }, [
    cle,
    complet,
    finAvantDebut,
    saisie.typeCongeId,
    saisie.debut,
    saisie.fin,
    saisie.debutDemiJournee,
    saisie.finDemiJournee,
    saisie.motifDerogation,
    t,
    tErreurs,
  ]);

  // Dérivé, jamais effacé dans un effet : un aperçu qui ne répond pas à la
  // période affichée n'est pas un aperçu.
  const apercu = apercuRecu?.cle === cle ? apercuRecu.valeur : null;

  const typeChoisi = types.items.find((type) => type.id === saisie.typeCongeId) ?? null;
  const justificatifManquant = apercu?.justificatifRequis === true;

  /*
   * `CA-2` et `CA-3` — l'envoi est fermé tant que l'aperçu n'a pas répondu,
   * qu'il annonce un solde insuffisant, ou qu'un justificatif est exigé. Le
   * dépôt de pièce arrive avec `HRP-061`, qui le rend obligatoire au serveur ;
   * ici l'écran refuse déjà d'envoyer sans.
   */
  const envoiPossible =
    apercu !== null &&
    apercu.suffisant &&
    apercu.refus.length === 0 &&
    !justificatifManquant &&
    !envoi &&
    !apercuEnCours;

  /**
   * Le préavis bloque-t-il, et une dérogation le lèverait-elle ?
   *
   * Lu sur le **dernier aperçu reçu** et non sur celui qui correspond à la
   * saisie courante, et maintenu dès qu'un motif est tapé. Sans cela, le
   * champ disparaîtrait à la première frappe — taper change la clé, la clé
   * périme l'aperçu — puis de nouveau une fois la dérogation acceptée,
   * emportant le motif avec lui.
   */
  const derogationProposee =
    saisie.motifDerogation !== '' ||
    (apercuRecu?.valeur.refus ?? []).some(
      (refus) =>
        refus.code === REFUS_CONTROLE.PREAVIS_NON_RESPECTE &&
        Number(refus.params?.['derogationPossible'] ?? 0) === 1,
    );

  async function envoyer(evenement: React.FormEvent): Promise<void> {
    evenement.preventDefault();
    setEnvoi(true);
    setBandeau(null);

    try {
      const demande = await apiFetch<DemandeFiche>('/conges/demandes', {
        method: 'POST',
        body: {
          typeCongeId: saisie.typeCongeId,
          debut: saisie.debut,
          fin: saisie.fin,
          debutDemiJournee: saisie.debutDemiJournee,
          finDemiJournee: saisie.finDemiJournee,
          motif: saisie.motif.trim() === '' ? null : saisie.motif.trim(),
          motifDerogation:
            saisie.motifDerogation.trim() === '' ? null : saisie.motifDerogation.trim(),
        },
      });
      // `CA-5` — la confirmation voyage dans l'URL : elle survit au
      // changement de page, qui remonte le composant de la liste.
      router.push(`/conges?envoyee=${demande.id}`);
    } catch (cause) {
      setBandeau(messageDErreur(cause, t, tErreurs));
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <form onSubmit={envoyer} className="space-y-6" noValidate>
      {bandeau ? (
        <p
          role="alert"
          className="border-destructive text-destructive rounded-md border p-3 text-sm"
        >
          {bandeau}
        </p>
      ) : null}

      <fieldset className="border-border grid gap-4 rounded-md border p-4 sm:grid-cols-2">
        <legend className="px-1 text-sm font-semibold">{t('demande.sections.periode')}</legend>

        <FormField id="typeCongeId" label={t('demande.champs.type')} required>
          <select
            className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm"
            value={saisie.typeCongeId}
            onChange={(evenement) => poser('typeCongeId', evenement.target.value)}
          >
            <option value="">{t('demande.champs.typeVide')}</option>
            {types.items
              .filter((type) => type.statut === 'ACTIVE')
              .map((type) => (
                <option key={type.id} value={type.id}>
                  {type.libelle}
                </option>
              ))}
          </select>
        </FormField>

        <FormField id="motif" label={t('demande.champs.motif')}>
          <Input
            value={saisie.motif}
            onChange={(evenement) => poser('motif', evenement.target.value)}
          />
        </FormField>

        {/*
          `HRP-061`, CA-3 — le champ n'apparaît que lorsqu'il sert : offert
          d'emblée, il ressemblerait à une case à cocher pour contourner le
          préavis, et il serait rempli par réflexe.
        */}
        {derogationProposee ? (
          <FormField
            id="motifDerogation"
            label={t('demande.champs.motifDerogation')}
            hint={t('demande.champs.aideDerogation')}
            required
          >
            <Input
              value={saisie.motifDerogation}
              onChange={(evenement) => poser('motifDerogation', evenement.target.value)}
            />
          </FormField>
        ) : null}

        <Borne
          id="debut"
          label={t('demande.champs.debut')}
          labelMoitie={t('demande.champs.debutMoitie')}
          date={saisie.debut}
          moitie={saisie.debutDemiJournee}
          onDate={(valeur) => poser('debut', valeur)}
          onMoitie={(valeur) => poser('debutDemiJournee', valeur)}
          t={t}
        />

        <Borne
          id="fin"
          label={t('demande.champs.fin')}
          labelMoitie={t('demande.champs.finMoitie')}
          date={saisie.fin}
          moitie={saisie.finDemiJournee}
          onDate={(valeur) => poser('fin', valeur)}
          onMoitie={(valeur) => poser('finDemiJournee', valeur)}
          erreur={finAvantDebut ? t('demande.erreurs.finAvantDebut') : undefined}
          t={t}
        />
      </fieldset>

      <Apercu
        apercu={apercu}
        enCours={apercuEnCours}
        complet={complet && !finAvantDebut}
        typeLibelle={typeChoisi?.libelle ?? ''}
        t={t}
      />

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!envoiPossible}>
          {t('demande.actions.envoyer')}
        </Button>
        <Button type="button" variant="outline" onClick={() => router.push('/conges')}>
          {t('demande.actions.annuler')}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Éléments
// ---------------------------------------------------------------------------

function Borne({
  id,
  label,
  labelMoitie,
  date,
  moitie,
  onDate,
  onMoitie,
  erreur,
  t,
}: {
  id: string;
  label: string;
  labelMoitie: string;
  date: string;
  moitie: Moitie;
  onDate: (valeur: string) => void;
  onMoitie: (valeur: Moitie) => void;
  erreur?: string | undefined;
  t: Traduire;
}): React.JSX.Element {
  return (
    <div className="space-y-2">
      <FormField id={id} label={label} required error={erreur}>
        <Input type="date" value={date} onChange={(evenement) => onDate(evenement.target.value)} />
      </FormField>
      <FormField id={`${id}Moitie`} label={labelMoitie}>
        <select
          className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm"
          value={moitie}
          onChange={(evenement) => onMoitie(evenement.target.value as Moitie)}
        >
          <option value="MATIN">{t('demande.moities.matin')}</option>
          <option value="APRES_MIDI">{t('demande.moities.apresMidi')}</option>
        </select>
      </FormField>
    </div>
  );
}

/**
 * L'aperçu (`CA-1`, `CA-3`, `CA-6`).
 *
 * `aria-live="polite"` : le décompte change pendant que l'employé saisit, et
 * un chiffre qui bouge sans être annoncé ne profite qu'à ceux qui le voient.
 */
function Apercu({
  apercu,
  enCours,
  complet,
  typeLibelle,
  t,
}: {
  apercu: ApercuDemande | null;
  enCours: boolean;
  complet: boolean;
  typeLibelle: string;
  t: Traduire;
}): React.JSX.Element {
  return (
    <section
      aria-live="polite"
      className="border-border space-y-3 rounded-md border p-4 text-sm"
      aria-label={t('demande.apercu.titre')}
    >
      <h2 className="text-sm font-semibold">{t('demande.apercu.titre')}</h2>

      {!complet ? <p className="text-muted-foreground">{t('demande.apercu.incomplet')}</p> : null}
      {complet && enCours ? <p role="status">{t('demande.apercu.calcul')}</p> : null}

      {apercu ? (
        <>
          <dl className="grid gap-2 sm:grid-cols-3">
            <Valeur
              libelle={t('demande.apercu.decomptes')}
              valeur={enJours(apercu.decompte.demiJournees)}
            />
            {apercu.decompteDuSolde ? (
              <>
                <Valeur
                  libelle={t('demande.apercu.soldeAvant')}
                  valeur={enJours(apercu.soldeAvantDemiJournees)}
                />
                <Valeur
                  libelle={t('demande.apercu.soldeApres')}
                  valeur={enJours(apercu.soldeApresDemiJournees)}
                />
              </>
            ) : (
              <Valeur
                libelle={t('demande.apercu.soldeAvant')}
                valeur={t('demande.apercu.sansSolde')}
              />
            )}
          </dl>

          {!apercu.suffisant ? (
            <p role="alert" className="text-destructive">
              {t('demande.erreurs.soldeInsuffisant', {
                manque: enJours(apercu.decompte.demiJournees - apercu.soldeAvantDemiJournees),
                type: typeLibelle,
              })}
            </p>
          ) : null}

          {apercu.justificatifRequis ? (
            <p role="alert" className="text-destructive">
              {t('demande.erreurs.justificatifRequis')}
            </p>
          ) : null}

          {apercu.refus.map((refus) => (
            <p key={refus.code} role="alert" className="text-destructive">
              {phraseDeRefus(refus, t)}
            </p>
          ))}

          <Exclus jours={apercu.decompte.jours} t={t} />

          {apercu.absencesEquipe.length > 0 ? (
            <div>
              <h3 className="font-medium">{t('demande.apercu.equipe')}</h3>
              <ul className="text-muted-foreground list-inside list-disc">
                {apercu.absencesEquipe.map((absence) => (
                  <li key={`${absence.nom}-${absence.debut}`}>
                    {/* `RG-CON-05` — « Absent(e) », jamais le type ni le motif. */}
                    {t('demande.apercu.absent', {
                      nom: absence.nom,
                      debut: absence.debut,
                      fin: absence.fin,
                    })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** Les jours traversés mais non retenus : c'est eux qui expliquent le total. */
function Exclus({
  jours,
  t,
}: {
  jours: readonly JourDecompte[];
  t: Traduire;
}): React.JSX.Element | null {
  const exclus = jours.filter((jour) => jour.demiJournees === 0);
  if (exclus.length === 0) return null;

  return (
    <div>
      <h3 className="font-medium">{t('demande.apercu.exclus')}</h3>
      <ul className="text-muted-foreground list-inside list-disc">
        {exclus.map((jour) => (
          <li key={jour.date}>
            {t(`demande.motifs.${jour.motif.toLowerCase()}`, {
              date: jour.date,
              ferie: jour.ferie ?? '',
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Valeur({ libelle, valeur }: { libelle: string; valeur: string }): React.JSX.Element {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{libelle}</dt>
      <dd className="font-medium">{valeur}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

/**
 * Demi-journées → jours, sans flottant.
 *
 * La division par deux d'un entier donne au plus une décimale, et c'est la
 * seule que l'affichage connaisse. Le calcul, lui, reste entier de bout en
 * bout (`HRP-058`).
 */
export function enJours(demiJournees: number): string {
  const entier = Math.trunc(demiJournees / 2);
  const reste = Math.abs(demiJournees % 2);
  return reste === 0 ? String(entier) : `${String(entier)},5`;
}

/**
 * Un refus de contrôle en phrase française (`HRP-061`).
 *
 * Par le **code** et ses paramètres, jamais par le message technique : le
 * serveur rend « rejected: controle-preavis », et c'est ici que cela devient
 * « déposez votre demande au plus tard le … ». Un refus qui ne dit pas de
 * combien on s'écarte ne se corrige pas.
 */
export function phraseDeRefus(refus: RefusControle, t: Traduire): string {
  const params = refus.params ?? {};
  switch (refus.code) {
    case REFUS_CONTROLE.EMPLOYE_INELIGIBLE:
      return t('demande.erreurs.employeIneligible');
    case REFUS_CONTROLE.PERIODE_PASSEE:
      return t('demande.erreurs.periodePassee');
    case REFUS_CONTROLE.PREAVIS_NON_RESPECTE:
      return t('demande.erreurs.preavis', {
        jours: Number(params['preavisJours'] ?? 0),
        date: String(params['premierJourPossible'] ?? ''),
      });
    case REFUS_CONTROLE.DEROGATION_INTERDITE:
      return t('demande.erreurs.derogationInterdite');
    case REFUS_CONTROLE.CHEVAUCHEMENT:
      return t('demande.erreurs.chevauchement', {
        debut: String(params['debut'] ?? ''),
        fin: String(params['fin'] ?? ''),
      });
    case REFUS_CONTROLE.JUSTIFICATIF_REQUIS:
      return t('demande.erreurs.justificatifRequis');
    default:
      return t('demande.erreurs.saisie');
  }
}

function messageDErreur(cause: unknown, t: Traduire, tErreurs: Traduire): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const regle = cause.details?.[0]?.rule;
  const parametres = cause.details?.[0]?.params ?? {};

  const codesControle: readonly string[] = Object.values(REFUS_CONTROLE);
  if (typeof regle === 'string' && codesControle.includes(regle)) {
    return phraseDeRefus(
      { code: regle as RefusControle['code'], champ: '', params: parametres },
      t,
    );
  }

  if (regle === REFUS_SOLDE.SOLDE_INSUFFISANT)
    return t('demande.erreurs.soldeInsuffisantServeur', {
      disponible: enJours(Number(parametres['disponibleDemiJournees'] ?? 0)),
      demande: enJours(Number(parametres['demandeDemiJournees'] ?? 0)),
    });
  if (regle === REFUS_SOLDE.SOLDE_FIGE) return t('demande.erreurs.soldeFige');
  if (regle === REFUS_DEMANDE.SANS_DOSSIER) return t('demande.erreurs.sansDossier');
  if (regle === REFUS_DEMANDE.TYPE_INACTIF) return t('demande.erreurs.typeInactif');
  if (regle === REFUS_DEMANDE.JUSTIFICATIF_INTROUVABLE)
    return t('demande.erreurs.justificatifIntrouvable');

  if (cause.code === 'VALIDATION_FAILED') return t('demande.erreurs.saisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
