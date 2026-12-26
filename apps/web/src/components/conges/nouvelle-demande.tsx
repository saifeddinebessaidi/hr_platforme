'use client';

import {
  MOTIF_MIN,
  REFUS_CONTROLE,
  REFUS_DEMANDE,
  REFUS_SOLDE,
  TITRE_DEMANDE_MAX,
  type ApercuDemande,
  type DemandeFiche,
  type FichierFiche,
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
import { Select } from '@/components/ui/select';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';
import { enBase64 } from '@/lib/fichier';
import { dateFr } from '@/lib/format';
import { dureesPossibles, enHeures, enJours, heureDuJour } from './commun';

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
  /** Autorisation : titre, heure de début et durée. */
  titre: string;
  heureDebutMinutes: string;
  dureeMinutes: string;
  motif: string;
  motifDerogation: string;
}

const VIDE: Saisie = {
  typeCongeId: '',
  debut: '',
  fin: '',
  debutDemiJournee: 'MATIN',
  finDemiJournee: 'APRES_MIDI',
  titre: '',
  heureDebutMinutes: '540',
  dureeMinutes: '',
  motif: '',
  motifDerogation: '',
};

export function NouvelleDemande(): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();

  const types = useListe<TypeCongeFiche>('/conges/demandes/types', 0);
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

  const typeChoisi = types.items.find((type) => type.id === saisie.typeCongeId) ?? null;
  const autorisation = typeChoisi?.nature === 'AUTORISATION';
  const [piece, setPiece] = React.useState<{ id: string; nom: string } | null>(null);
  const [depot, setDepot] = React.useState(false);

  /** `CA-4` — signalé **immédiatement**, sans attendre le serveur. */
  const finAvantDebut =
    !autorisation && saisie.debut !== '' && saisie.fin !== '' && saisie.fin < saisie.debut;
  const complet =
    saisie.typeCongeId !== '' &&
    saisie.debut !== '' &&
    (autorisation ? saisie.dureeMinutes !== '' : saisie.fin !== '');

  /**
   * Ce qu'on demande au serveur, **et** la clé de l'aperçu : ce qu'il répond
   * ne vaut que pour ce corps-là. La dérogation en fait partie, elle change le
   * verdict (`HRP-061`, CA-3).
   */
  const corps = JSON.stringify({
    typeCongeId: saisie.typeCongeId,
    debut: saisie.debut,
    ...(autorisation
      ? {
          fin: saisie.debut,
          heureDebutMinutes: Number(saisie.heureDebutMinutes),
          dureeMinutes: Number(saisie.dureeMinutes),
        }
      : {
          fin: saisie.fin,
          debutDemiJournee: saisie.debutDemiJournee,
          finDemiJournee: saisie.finDemiJournee,
        }),
    ...(saisie.motifDerogation.trim().length >= MOTIF_MIN
      ? { motifDerogation: saisie.motifDerogation.trim() }
      : {}),
  });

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
        body: JSON.parse(corps) as Record<string, unknown>,
      })
        .then((resultat) => {
          if (!abandonne) setApercuRecu({ cle: corps, valeur: resultat });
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
  }, [corps, complet, finAvantDebut, t, tErreurs]);

  // Dérivé, jamais effacé dans un effet : un aperçu qui ne répond pas à la
  // période affichée n'est pas un aperçu.
  const apercu = apercuRecu?.cle === corps ? apercuRecu.valeur : null;

  // L'aperçu ne connaît ni la pièce ni les textes : l'écran répond pour eux.
  const refus = (apercu?.refus ?? []).filter(
    ({ code }) =>
      code !== REFUS_CONTROLE.JUSTIFICATIF_REQUIS &&
      code !== REFUS_CONTROLE.AUTORISATION_INCOMPLETE,
  );
  const justificatifManquant = typeChoisi?.justificatifRequis === true && piece === null;
  const textesManquants =
    autorisation && (saisie.titre.trim() === '' || saisie.motif.trim() === '');

  /*
   * `CA-2` et `CA-3` — l'envoi est fermé tant que l'aperçu n'a pas répondu,
   * qu'il annonce un refus, ou qu'il manque la pièce ou les textes exigés.
   */
  const envoiPossible =
    apercu !== null &&
    apercu.suffisant &&
    refus.length === 0 &&
    !justificatifManquant &&
    !textesManquants &&
    !depot &&
    !envoi &&
    !apercuEnCours;

  async function deposer(fichier: File): Promise<void> {
    setDepot(true);
    setBandeau(null);
    setPiece(null);
    try {
      const fiche = await apiFetch<FichierFiche>('/conges/justificatifs', {
        method: 'POST',
        body: { nomFichier: fichier.name, contenuBase64: await enBase64(fichier) },
      });
      setPiece({ id: fiche.id, nom: fichier.name });
    } catch (cause) {
      setBandeau(
        cause instanceof ApiError && cause.code !== RESEAU
          ? t('demande.erreurs.pieceRefusee')
          : messageDErreur(cause, t, tErreurs),
      );
    } finally {
      setDepot(false);
    }
  }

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
          ...(JSON.parse(corps) as Record<string, unknown>),
          ...(autorisation ? { titre: saisie.titre.trim() } : {}),
          motif: saisie.motif.trim() === '' ? null : saisie.motif.trim(),
          motifDerogation:
            saisie.motifDerogation.trim() === '' ? null : saisie.motifDerogation.trim(),
          ...(piece ? { justificatifId: piece.id } : {}),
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

      <fieldset className="border-border-soft bg-card shadow-card grid gap-4 rounded-xl border p-4 sm:grid-cols-2">
        <legend className="px-1 text-sm font-semibold">{t('demande.sections.periode')}</legend>

        <FormField id="typeCongeId" label={t('demande.champs.type')} required>
          <Select
            value={saisie.typeCongeId}
            onChange={(evenement) => {
              // Le plafond d'un type ne vaut pas pour un autre.
              setSaisie((p) => ({ ...p, typeCongeId: evenement.target.value, dureeMinutes: '' }));
              setPiece(null);
            }}
          >
            <option value="">{t('demande.champs.typeVide')}</option>
            {types.items
              .filter((type) => type.statut === 'ACTIVE')
              .map((type) => (
                <option key={type.id} value={type.id}>
                  {type.libelle}
                </option>
              ))}
          </Select>
        </FormField>

        {autorisation ? (
          <FormField id="titre" label={t('demande.champs.titre')} required>
            <Input
              maxLength={TITRE_DEMANDE_MAX}
              value={saisie.titre}
              onChange={(evenement) => poser('titre', evenement.target.value)}
            />
          </FormField>
        ) : null}

        <FormField
          id="motif"
          label={t(autorisation ? 'demande.champs.motifRequis' : 'demande.champs.motif')}
          required={autorisation}
        >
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

        {autorisation ? (
          <Horaire type={typeChoisi} saisie={saisie} poser={poser} t={t} />
        ) : (
          <>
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
          </>
        )}

        {typeChoisi?.justificatifRequis ? (
          <FormField
            id="justificatif"
            label={t('demande.champs.justificatif')}
            hint={
              depot
                ? t('demande.pieceEnvoi')
                : piece
                  ? t('demande.pieceJointe', { nom: piece.nom })
                  : t('demande.champs.aideJustificatif')
            }
            required
          >
            <Input
              key={typeChoisi.id}
              type="file"
              accept=".pdf,.png,.jpg,.jpeg"
              onChange={(evenement) => {
                const fichier = evenement.target.files?.[0];
                if (fichier) void deposer(fichier);
              }}
            />
          </FormField>
        ) : null}
      </fieldset>

      <Apercu
        apercu={apercu}
        refus={refus}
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

/** Une autorisation : un jour, une heure de début, une durée au créneau près. */
function Horaire({
  type,
  saisie,
  poser,
  t,
}: {
  type: TypeCongeFiche;
  saisie: Saisie;
  poser: <C extends keyof Saisie>(cle: C, valeur: Saisie[C]) => void;
  t: Traduire;
}): React.JSX.Element {
  const creneau = type.creneauMinutes ?? 30;
  const plafond = type.plafondJournalierMinutes ?? creneau;

  return (
    <>
      <FormField id="debut" label={t('demande.champs.jour')} required>
        <Input
          type="date"
          value={saisie.debut}
          onChange={(evenement) => poser('debut', evenement.target.value)}
        />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="heureDebut" label={t('demande.champs.heureDebut')} required>
          <Select
            value={saisie.heureDebutMinutes}
            onChange={(evenement) => poser('heureDebutMinutes', evenement.target.value)}
          >
            {Array.from({ length: 48 }, (_, rang) => rang * 30).map((minutes) => (
              <option key={minutes} value={minutes}>
                {heureDuJour(minutes)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          id="duree"
          label={t('demande.champs.duree')}
          hint={t('demande.champs.aideDuree', { plafond: enHeures(plafond) })}
          required
        >
          <Select
            value={saisie.dureeMinutes}
            onChange={(evenement) => poser('dureeMinutes', evenement.target.value)}
          >
            <option value="">{t('demande.champs.dureeVide')}</option>
            {dureesPossibles(creneau, plafond).map((minutes) => (
              <option key={minutes} value={minutes}>
                {enHeures(minutes)}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
    </>
  );
}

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
        <Select value={moitie} onChange={(evenement) => onMoitie(evenement.target.value as Moitie)}>
          <option value="MATIN">{t('demande.moities.matin')}</option>
          <option value="APRES_MIDI">{t('demande.moities.apresMidi')}</option>
        </Select>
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
  refus,
  enCours,
  complet,
  typeLibelle,
  t,
}: {
  apercu: ApercuDemande | null;
  /** Ce qui bloque encore, pièce et textes exceptés. */
  refus: readonly RefusControle[];
  enCours: boolean;
  complet: boolean;
  typeLibelle: string;
  t: Traduire;
}): React.JSX.Element {
  return (
    <section
      aria-live="polite"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4 text-sm"
      aria-label={t('demande.apercu.titre')}
    >
      <h2 className="text-sm font-semibold">{t('demande.apercu.titre')}</h2>

      {!complet ? <p className="text-muted-foreground">{t('demande.apercu.incomplet')}</p> : null}
      {complet && enCours ? <p role="status">{t('demande.apercu.calcul')}</p> : null}

      {apercu ? (
        <>
          <dl className="grid gap-2 sm:grid-cols-3">
            <Valeur
              libelle={t(
                apercu.dureeMinutes === null ? 'demande.apercu.decomptes' : 'demande.apercu.duree',
              )}
              valeur={
                apercu.dureeMinutes === null
                  ? enJours(apercu.decompte.demiJournees)
                  : enHeures(apercu.dureeMinutes)
              }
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

          {refus.map((ligne) => (
            <p key={ligne.code} role="alert" className="text-destructive">
              {phraseDeRefus(ligne, t)}
            </p>
          ))}

          {apercu.dureeMinutes === null ? <Exclus jours={apercu.decompte.jours} t={t} /> : null}

          {apercu.absencesEquipe.length > 0 ? (
            <div>
              <h3 className="font-medium">{t('demande.apercu.equipe')}</h3>
              <ul className="text-muted-foreground list-inside list-disc">
                {apercu.absencesEquipe.map((absence) => (
                  <li key={`${absence.nom}-${absence.debut}`}>
                    {/* `RG-CON-05` — « Absent(e) », jamais le type ni le motif. */}
                    {t('demande.apercu.absent', {
                      nom: absence.nom,
                      debut: dateFr(absence.debut),
                      fin: dateFr(absence.fin),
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
              date: dateFr(jour.date),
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
    case REFUS_CONTROLE.AUTORISATION_INCOMPLETE:
      return t('demande.erreurs.autorisationIncomplete');
    case REFUS_CONTROLE.AUTORISATION_HORS_JOUR:
      return t('demande.erreurs.autorisationHorsJour');
    case REFUS_CONTROLE.CRENEAU_NON_RESPECTE:
      return t('demande.erreurs.creneau', {
        creneau: enHeures(Number(params['creneauMinutes'] ?? 0)),
      });
    case REFUS_CONTROLE.PLAFOND_JOURNALIER:
      return t('demande.erreurs.plafondJournalier', {
        plafond: enHeures(Number(params['plafondMinutes'] ?? 0)),
        pose: enHeures(Number(params['dejaPoseMinutes'] ?? 0)),
      });
    case REFUS_CONTROLE.JOUR_NON_TRAVAILLE:
      return t('demande.erreurs.jourNonTravaille');
    case REFUS_CONTROLE.PLAFOND_ANNUEL:
      return t('demande.erreurs.plafondAnnuel', {
        annee: String(params['annee'] ?? ''),
        plafond: enJours(Number(params['plafondDemiJournees'] ?? 0)),
        pose: enJours(Number(params['dejaPoseDemiJournees'] ?? 0)),
      });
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
