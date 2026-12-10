'use client';

import {
  EXIGENCES_COMPETENCE,
  MOTIFS_DEMANDE_POSTE,
  PERMISSIONS,
  TYPES_CONTRAT,
  appliquerModelePoste,
  type ApercuCandidatsInterne,
  type CompetenceFiche,
  type CreerDemandePosteInput,
  type DemandePosteFiche,
  type DepartementFiche,
  type ExigenceCompetence,
  type FicheAnnuaire,
  type ModelePosteLigne,
  type Paginated,
  type PreRemplissageDemandePoste,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { messageGeneral, refusParChamp } from './refus';

/**
 * Demande de poste — écran `POS-REQ-001` (`HRP-107`, `EXI-POS-01`).
 *
 * Six décisions le structurent.
 *
 * **Le pré-remplissage est fait par la fonction du serveur** (`CA-1`) :
 * l'écran importe `appliquerModelePoste`, littéralement celle que
 * `PostesService.creer` exécute (`HRP-109`). C'est l'engagement de `HRP-082`
 * sur le score en direct, repris — deux copies écrites séparément auraient
 * fini par ne pas reporter les mêmes champs, et c'est celle de l'écran qu'on
 * aurait crue au moment de soumettre. **Le modèle cède, la saisie l'emporte** :
 * choisir un modèle après avoir tapé ne réécrit rien de ce qui est rempli.
 *
 * **Les compétences se saisissent dans le référentiel, jamais en texte
 * libre** (`CA-2`). Le ticket est explicite : « laisser créer librement du
 * texte libre ruinerait la correspondance interne en quelques semaines ».
 * L'autocomplétion lit `/competences` ; une compétence absente se **crée**,
 * et la ligne créée est **signalée comme nouvelle** jusqu'à la soumission.
 *
 * **L'aperçu de faisabilité vient du serveur** (`CA-3`) : le seuil, la règle
 * de couverture et le compte sont ceux que `HRP-110` reprendra. Le recalculer
 * au navigateur aurait créé la seconde vérité — celle qu'on lit au moment de
 * décider d'ouvrir un poste.
 *
 * **La lecture seule a une cause et elle vient du serveur** (`CA-4`) : la
 * demande n'est modifiable qu'en brouillon, et c'est `actions` qui le dit
 * (`HRP-069`) — une règle rejouée ici serait la première lue et la seconde à
 * décider. Le valideur est notifié par le serveur à la soumission
 * (`HRP-106`), l'écran n'a rien à en faire.
 *
 * **Le brouillon vit au serveur** (`CA-5`), pas dans le navigateur : il est
 * créé dès le premier enregistrement et repris par son identifiant. Un
 * brouillon gardé en mémoire locale se serait perdu au changement de poste de
 * travail, et n'aurait pas survécu à « je finis demain ».
 *
 * **Le budget est une clé absente, pas un champ grisé** (`CA-6`) :
 * `budgetLisible` dit laquelle des deux situations on regarde, et sans le
 * droit la section n'est **pas rendue** — un champ désactivé aurait dit qu'il
 * existe et qu'il est rempli (`HRP-039`, `HRP-040`).
 */
export function DemandePoste({ demandeId }: { demandeId: string | null }): React.JSX.Element {
  const t = useTranslations('demandesPoste');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutCreer = permissions.has(PERMISSIONS.POSTES_DEMANDE_CREER);

  const [version, setVersion] = React.useState(0);
  const [id, setId] = React.useState<string | null>(demandeId);
  const demande = useRessource<DemandePosteFiche>(
    id === null ? null : `/postes/demandes/${id}`,
    version,
  );

  if (!peutCreer) return <p role="alert">{tErreurs('FORBIDDEN')}</p>;
  if (id !== null && demande.chargement) return <p role="status">{t('chargement')}</p>;
  if (id !== null && demande.erreur) return <p role="alert">{tErreurs(demande.erreur)}</p>;

  return (
    <Formulaire
      key={`${id ?? 'neuve'}#${String(version)}`}
      fiche={demande.valeur ?? null}
      adopter={setId}
      recharger={() => setVersion((precedente) => precedente + 1)}
    />
  );
}

// ---------------------------------------------------------------------------
// Le formulaire
// ---------------------------------------------------------------------------

/** Une exigence en cours de saisie, avec la marque de `CA-2`. */
interface ExigenceSaisie {
  competenceId: string;
  exigence: ExigenceCompetence;
  niveauMin: number;
  /** `CA-2` — créée à l'instant depuis ce formulaire, donc **signalée**. */
  nouvelle?: boolean;
}

function Formulaire({
  fiche,
  adopter,
  recharger,
}: {
  fiche: DemandePosteFiche | null;
  adopter: (id: string) => void;
  recharger: () => void;
}): React.JSX.Element {
  const t = useTranslations('demandesPoste');
  const tErreurs = useTranslations('erreurs');

  const permissions = usePermissions();
  const departements = useListe<DepartementFiche>('/departements', 0);
  const modeles = useListe<ModelePosteLigne>('/postes/modeles?statut=PUBLIE', 0);

  /*
   * `CA-4` — la lecture seule vient du **serveur** : `actions` porte les
   * gestes offerts depuis cet état (`HRP-069`), et `modifier` n'y figure que
   * sur un brouillon. Une demande neuve est évidemment modifiable.
   */
  const lectureSeule = fiche !== null && !fiche.actions.includes('soumettre');
  // `CA-6` — sans le droit, la section budget n'est pas rendue du tout.
  const budgetLisible = fiche === null ? true : fiche.budgetLisible;

  const [saisie, setSaisie] = React.useState<Saisie>(() => saisieDe(fiche));
  const [competences, setCompetences] = React.useState<ExigenceSaisie[]>(() =>
    (fiche?.competences ?? []).map((exigence) => ({
      competenceId: exigence.competenceId,
      exigence: exigence.exigence,
      niveauMin: exigence.niveauMin,
    })),
  );
  const [modeleId, setModeleId] = React.useState<string | null>(
    fiche?.provenance?.modeleId ?? null,
  );
  const [refus, setRefus] = React.useState<Record<string, string>>({});
  const [bandeau, setBandeau] = React.useState<string | null>(null);
  const [succes, setSucces] = React.useState<string | null>(null);

  const corps = (): CreerDemandePosteInput =>
    ({
      ...saisie,
      experienceMinAnnees: nombreOuNull(saisie.experienceMinAnnees),
      budgetMin: budgetLisible ? vide(saisie.budgetMin) : null,
      budgetMax: budgetLisible ? vide(saisie.budgetMax) : null,
      competences: competences.map(({ competenceId, exigence, niveauMin }) => ({
        competenceId,
        exigence,
        niveauMin,
      })),
      ...(fiche === null && modeleId !== null ? { modeleId } : {}),
    }) as CreerDemandePosteInput;

  const agir = async (appel: () => Promise<unknown>, message: string): Promise<void> => {
    setRefus({});
    setBandeau(null);
    setSucces(null);
    try {
      await appel();
      setSucces(message);
      recharger();
    } catch (cause) {
      // `CA-7` — chaque refus se pose **sous son champ** ; ce qui ne se
      // rattache à aucun champ reste en bandeau.
      setRefus(refusParChamp(cause, t));
      setBandeau(messageGeneral(cause, t, tErreurs));
    }
  };

  /**
   * `CA-1` — appliquer un modèle, par la fonction du serveur.
   *
   * Le pré-remplissage est **demandé au serveur** (`HRP-109`) plutôt que
   * recomposé depuis la liste : c'est lui qui refuse un modèle archivé, et la
   * liste pourrait l'avoir été entre son chargement et ce clic.
   */
  const appliquerModele = async (choisi: string): Promise<void> => {
    setModeleId(choisi);
    setBandeau(null);
    try {
      const modele = await apiFetch<PreRemplissageDemandePoste>(
        `/postes/modeles/${choisi}/pre-remplissage`,
      );
      const fusionnee = appliquerModelePoste(
        {
          intitule: modele.intitule,
          missions: modele.missions,
          experienceMinAnnees: modele.experienceMinAnnees,
          competences: modele.competences.map((exigence) => ({
            competenceId: exigence.competenceId,
            exigence: exigence.exigence,
            niveauMin: exigence.niveauMin,
          })),
        },
        corps(),
      );

      setSaisie((precedente) => ({
        ...precedente,
        intitule: fusionnee.intitule,
        missions: fusionnee.missions ?? '',
        experienceMinAnnees:
          fusionnee.experienceMinAnnees === null || fusionnee.experienceMinAnnees === undefined
            ? ''
            : String(fusionnee.experienceMinAnnees),
      }));
      setCompetences(
        fusionnee.competences.map((exigence) => ({
          competenceId: exigence.competenceId,
          exigence: exigence.exigence,
          niveauMin: exigence.niveauMin,
        })),
      );
    } catch (cause) {
      setBandeau(messageGeneral(cause, t, tErreurs));
    }
  };

  return (
    <div className="space-y-6">
      {succes ? (
        <p role="status" className="text-sm font-medium">
          {succes}
        </p>
      ) : null}
      {bandeau ? (
        <p role="alert" className="text-destructive text-sm">
          {bandeau}
        </p>
      ) : null}

      {/*
        La correspondance interne (`HRP-111`) : un lien et non un bouton — il
        se copie, s'ouvre dans un onglet, se met en favori (`HRP-052`). Rendu
        sous sa **propre** permission, parce que c'est une lecture du profil
        de compétences de chaque employé et non une vue de ce poste.
      */}
      {fiche && permissions.has(PERMISSIONS.POSTES_CORRESPONDANCE_CONSULTER) ? (
        <Link
          href={`/postes/demandes/${fiche.id}/correspondance`}
          className="text-sm font-medium underline"
        >
          {t('voirCorrespondance')}
        </Link>
      ) : null}

      {/*
        Le suivi de publication externe (`HRP-114`), même forme et même
        raison : un lien, sous sa propre permission — « où ce poste est-il
        publié » se lit sans pouvoir y toucher (matrice produit : « Manager :
        voir statut »).
      */}
      {fiche && permissions.has(PERMISSIONS.POSTES_PUBLICATION_CONSULTER) ? (
        <Link
          href={`/postes/demandes/${fiche.id}/publications`}
          className="text-sm font-medium underline"
        >
          {t('voirPublications')}
        </Link>
      ) : null}

      {lectureSeule && fiche ? (
        <p className="text-muted-foreground border-border rounded-md border px-3 py-2 text-sm">
          {t('lectureSeule', { statut: t(`statuts.${fiche.statut.toLowerCase()}`) })}
        </p>
      ) : null}

      {/* `CA-1` — partir d'un modèle plutôt que d'une page blanche. Offert à
          la seule création : changer de modèle sous une demande déjà
          enregistrée réécrirait une provenance qui ne se réécrit pas. */}
      {fiche === null ? (
        <FormField id="demande-modele" label={t('champs.modele')} hint={t('aides.modele')}>
          <select
            className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
            value={modeleId ?? ''}
            onChange={(evenement) => {
              if (evenement.target.value !== '') void appliquerModele(evenement.target.value);
            }}
          >
            <option value="">{t('sansModele')}</option>
            {modeles.items.map((modele) => (
              <option key={modele.id} value={modele.id}>
                {modele.intitule}
              </option>
            ))}
          </select>
        </FormField>
      ) : null}

      <Section titre={t('sections.contexte')}>
        <FormField
          id="demande-intitule"
          label={t('champs.intitule')}
          required
          error={refus['intitule']}
        >
          <Input
            value={saisie.intitule}
            readOnly={lectureSeule}
            onChange={(evenement) => setSaisie({ ...saisie, intitule: evenement.target.value })}
          />
        </FormField>

        <div className="grid gap-4 md:grid-cols-2">
          <FormField
            id="demande-departement"
            label={t('champs.departement')}
            required
            error={refus['departementId']}
          >
            <select
              className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              value={saisie.departementId}
              disabled={lectureSeule}
              onChange={(evenement) =>
                setSaisie({ ...saisie, departementId: evenement.target.value })
              }
            >
              <option value="">{t('choisir')}</option>
              {departements.items.map((departement) => (
                <option key={departement.id} value={departement.id}>
                  {departement.nom}
                </option>
              ))}
            </select>
          </FormField>

          <ChoixManager
            valeur={saisie.managerRecruteurId}
            nomConnu={fiche?.managerRecruteur.nom ?? null}
            lectureSeule={lectureSeule}
            erreur={refus['managerRecruteurId']}
            changer={(id) => setSaisie({ ...saisie, managerRecruteurId: id })}
          />

          <FormField
            id="demande-contrat"
            label={t('champs.typeContrat')}
            required
            error={refus['typeContrat']}
          >
            <select
              className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              value={saisie.typeContrat}
              disabled={lectureSeule}
              onChange={(evenement) =>
                setSaisie({ ...saisie, typeContrat: evenement.target.value })
              }
            >
              {TYPES_CONTRAT.map((type) => (
                <option key={type} value={type}>
                  {t(`contrats.${type.toLowerCase()}`)}
                </option>
              ))}
            </select>
          </FormField>

          <FormField id="demande-motif" label={t('champs.motif')} required error={refus['motif']}>
            <select
              className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              value={saisie.motif}
              disabled={lectureSeule}
              onChange={(evenement) => setSaisie({ ...saisie, motif: evenement.target.value })}
            >
              {MOTIFS_DEMANDE_POSTE.map((motif) => (
                <option key={motif} value={motif}>
                  {t(`motifs.${motif.toLowerCase()}`)}
                </option>
              ))}
            </select>
          </FormField>

          <FormField
            id="demande-date"
            label={t('champs.dateSouhaitee')}
            error={refus['dateSouhaitee']}
          >
            <Input
              type="date"
              value={saisie.dateSouhaitee}
              readOnly={lectureSeule}
              onChange={(evenement) =>
                setSaisie({ ...saisie, dateSouhaitee: evenement.target.value })
              }
            />
          </FormField>
        </div>

        <FormField id="demande-missions" label={t('champs.missions')} error={refus['missions']}>
          <textarea
            className="border-input bg-background min-h-32 w-full rounded-md border px-3 py-2 text-sm"
            value={saisie.missions}
            readOnly={lectureSeule}
            onChange={(evenement) => setSaisie({ ...saisie, missions: evenement.target.value })}
          />
        </FormField>
      </Section>

      <Section titre={t('sections.exigences')}>
        <FormField
          id="demande-experience"
          label={t('champs.experience')}
          error={refus['experienceMinAnnees']}
        >
          <Input
            type="number"
            min={0}
            max={50}
            value={saisie.experienceMinAnnees}
            readOnly={lectureSeule}
            onChange={(evenement) =>
              setSaisie({ ...saisie, experienceMinAnnees: evenement.target.value })
            }
          />
        </FormField>

        <Competences
          competences={competences}
          lectureSeule={lectureSeule}
          erreur={refus['competences']}
          changer={setCompetences}
          signaler={setBandeau}
        />

        <ApercuCandidats competences={competences} />
      </Section>

      {/* `CA-6` — la section n'est pas rendue sans le droit. Un champ grisé
          aurait dit qu'il existe et qu'il est rempli (`HRP-039`). */}
      {budgetLisible ? (
        <Section titre={t('sections.budget')}>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField
              id="demande-budget-min"
              label={t('champs.budgetMin')}
              error={refus['budgetMin']}
            >
              <Input
                value={saisie.budgetMin}
                readOnly={lectureSeule}
                onChange={(evenement) =>
                  setSaisie({ ...saisie, budgetMin: evenement.target.value })
                }
              />
            </FormField>

            <FormField
              id="demande-budget-max"
              label={t('champs.budgetMax')}
              error={refus['budgetMax']}
            >
              <Input
                value={saisie.budgetMax}
                readOnly={lectureSeule}
                onChange={(evenement) =>
                  setSaisie({ ...saisie, budgetMax: evenement.target.value })
                }
              />
            </FormField>
          </div>
        </Section>
      ) : (
        <p className="text-muted-foreground text-sm">{t('budgetReserve')}</p>
      )}

      {/* `CA-2` du ticket `HRP-106` — le circuit, tel que le serveur le dit. */}
      {fiche?.etapeAttendue ? (
        <Section titre={t('sections.circuit')}>
          <p className="text-sm">
            {t('etapeAttendue', {
              position: fiche.etapeAttendue.position,
              valideur: t(`valideurs.${fiche.etapeAttendue.libelle.toLowerCase()}`),
            })}
          </p>
        </Section>
      ) : null}

      {lectureSeule ? null : (
        <div className="flex flex-wrap gap-2">
          {/* `CA-5` — le brouillon vit au serveur dès le premier
              enregistrement, et se reprend par son identifiant. */}
          <Button
            onClick={() =>
              void agir(async () => {
                if (fiche === null) {
                  const cree = await apiFetch<{ id: string }>('/postes/demandes', {
                    method: 'POST',
                    body: corps(),
                  });
                  adopter(cree.id);
                  return cree;
                }
                return apiFetch(`/postes/demandes/${fiche.id}`, {
                  method: 'PATCH',
                  body: sansModele(corps()),
                });
              }, t('enregistree'))
            }
          >
            {t('enregistrer')}
          </Button>

          {fiche?.actions.includes('soumettre') ? (
            <Button
              variant="secondary"
              onClick={() =>
                void agir(
                  () => apiFetch(`/postes/demandes/${fiche.id}/soumettre`, { method: 'POST' }),
                  t('soumise'),
                )
              }
            >
              {t('soumettre')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Le manager recruteur
// ---------------------------------------------------------------------------

/**
 * Le manager recruteur, choisi **dans l'annuaire** (`HRP-041`).
 *
 * Une recherche et non un menu déroulant : la page d'annuaire plafonne à cent
 * lignes (`PAGE_SIZE_MAX`), et une liste qui s'arrête là sans le dire ferait
 * chercher une personne qu'elle n'a simplement pas chargée — « un libellé
 * “tous” au-dessus d'une liste qui en cache une partie serait un mensonge
 * d'interface » (`HRP-049`). C'est aussi le **seul chemin de recherche de
 * personnes** du produit (`HRP-051`) : un second finirait par ne plus trouver
 * les mêmes gens.
 */
function ChoixManager({
  valeur,
  nomConnu,
  lectureSeule,
  erreur,
  changer,
}: {
  valeur: string;
  nomConnu: string | null;
  lectureSeule: boolean;
  erreur: string | undefined;
  changer: (id: string) => void;
}): React.JSX.Element {
  const t = useTranslations('demandesPoste');
  const [recherche, setRecherche] = React.useState('');
  const [nom, setNom] = React.useState<string | null>(nomConnu);

  const terme = recherche.trim();
  const page = useRessource<Paginated<FicheAnnuaire>>(
    terme.length < 2 ? null : `/annuaire?recherche=${encodeURIComponent(terme)}&pageSize=20`,
    0,
  );

  if (lectureSeule) {
    return (
      <FormField id="demande-manager" label={t('champs.managerRecruteur')}>
        <Input value={nom ?? valeur} readOnly />
      </FormField>
    );
  }

  return (
    <div className="space-y-2">
      <FormField
        id="demande-manager"
        label={t('champs.managerRecruteur')}
        required
        error={erreur}
        hint={nom === null ? t('aides.manager') : t('managerChoisi', { nom })}
      >
        <Input value={recherche} onChange={(evenement) => setRecherche(evenement.target.value)} />
      </FormField>

      {terme.length >= 2 && !page.chargement ? (
        <ul className="flex flex-wrap gap-2">
          {(page.valeur?.items ?? []).map((personne) => (
            <li key={personne.id}>
              <Button
                variant="outline"
                onClick={() => {
                  changer(personne.id);
                  setNom(`${personne.prenom} ${personne.nom}`);
                  setRecherche('');
                }}
              >
                {personne.prenom} {personne.nom}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// CA-2 — les compétences viennent du référentiel
// ---------------------------------------------------------------------------

function Competences({
  competences,
  lectureSeule,
  erreur,
  changer,
  signaler,
}: {
  competences: readonly ExigenceSaisie[];
  lectureSeule: boolean;
  erreur: string | undefined;
  changer: (competences: ExigenceSaisie[]) => void;
  signaler: (message: string | null) => void;
}): React.JSX.Element {
  const t = useTranslations('demandesPoste');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutCreerUneCompetence = permissions.has(PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const referentiel = useListe<CompetenceFiche>('/competences', version);
  const [recherche, setRecherche] = React.useState('');

  const libelles = new Map(referentiel.items.map((competence) => [competence.id, competence]));
  const saisies = new Set(competences.map((exigence) => exigence.competenceId));

  /*
   * L'autocomplétion est un **filtre local** sur le référentiel déjà chargé :
   * une requête par frappe aurait fait de la saisie d'un libellé de douze
   * lettres douze appels, pour un catalogue qui tient en quelques centaines
   * de lignes. La recherche serveur existe (`/competences?recherche=`) et
   * reste la bonne réponse le jour où le référentiel grossit.
   */
  const terme = recherche.trim().toLowerCase();
  const suggestions =
    terme === ''
      ? []
      : referentiel.items
          .filter(
            (competence) =>
              !competence.archivee &&
              !saisies.has(competence.id) &&
              competence.libelle.toLowerCase().includes(terme),
          )
          .slice(0, 8);

  // `CA-2` — la compétence absente du référentiel. Le libellé est comparé
  // **normalisé comme le serveur le fera**, à ceci près que l'autorité reste
  // la base (`HRP-105`) : on propose, elle tranche.
  const exacte = referentiel.items.some((competence) => competence.libelle.toLowerCase() === terme);

  const creer = async (): Promise<void> => {
    signaler(null);
    try {
      const creee = await apiFetch<CompetenceFiche>('/competences', {
        method: 'POST',
        body: { libelle: recherche.trim(), categorie: 'METIER' },
      });
      changer([
        ...competences,
        // `CA-2` — **signalée comme nouvelle** : c'est la marque qui dit au
        // lecteur que ce libellé n'existait pas, donc que personne ne le
        // détient encore et que l'aperçu de faisabilité en tiendra compte.
        { competenceId: creee.id, exigence: 'REQUISE', niveauMin: 1, nouvelle: true },
      ]);
      setRecherche('');
      setVersion((precedente) => precedente + 1);
    } catch (cause) {
      signaler(messageGeneral(cause, t, tErreurs));
    }
  };

  return (
    <fieldset className="border-border space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-semibold">{t('competences')}</legend>

      {erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur}
        </p>
      ) : null}

      {competences.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucuneCompetence')}</p>
      ) : (
        <ul className="space-y-2">
          {competences.map((exigence, index) => (
            <li
              key={exigence.competenceId}
              className="flex flex-wrap items-end gap-3 sm:flex-nowrap"
            >
              <span className="min-w-40 flex-1 text-sm">
                {libelles.get(exigence.competenceId)?.libelle ?? exigence.competenceId}
                {exigence.nouvelle === true ? (
                  <span className="text-muted-foreground"> — {t('competenceNouvelle')}</span>
                ) : null}
              </span>

              <FormField
                id={`demande-exigence-${exigence.competenceId}`}
                label={t('champs.exigence')}
                className="min-w-40"
              >
                <select
                  className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                  value={exigence.exigence}
                  disabled={lectureSeule}
                  onChange={(evenement) =>
                    changer(
                      remplacer(competences, index, {
                        ...exigence,
                        exigence: evenement.target.value as ExigenceCompetence,
                      }),
                    )
                  }
                >
                  {EXIGENCES_COMPETENCE.map((valeur) => (
                    <option key={valeur} value={valeur}>
                      {t(`exigences.${valeur.toLowerCase()}`)}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField
                id={`demande-niveau-${exigence.competenceId}`}
                label={t('champs.niveauMin')}
                className="min-w-28"
              >
                <Input
                  type="number"
                  min={1}
                  value={String(exigence.niveauMin)}
                  readOnly={lectureSeule}
                  onChange={(evenement) =>
                    changer(
                      remplacer(competences, index, {
                        ...exigence,
                        niveauMin: Number(evenement.target.value),
                      }),
                    )
                  }
                />
              </FormField>

              {lectureSeule ? null : (
                <Button
                  variant="ghost"
                  onClick={() => changer(competences.filter((_, rang) => rang !== index))}
                >
                  {t('retirer')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {lectureSeule ? null : (
        <div className="space-y-2">
          <FormField
            id="demande-recherche-competence"
            label={t('champs.chercherCompetence')}
            hint={t('aides.referentiel')}
          >
            <Input
              value={recherche}
              onChange={(evenement) => setRecherche(evenement.target.value)}
            />
          </FormField>

          {suggestions.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {suggestions.map((competence) => (
                <li key={competence.id}>
                  <Button
                    variant="outline"
                    onClick={() => {
                      changer([
                        ...competences,
                        { competenceId: competence.id, exigence: 'REQUISE', niveauMin: 1 },
                      ]);
                      setRecherche('');
                    }}
                  >
                    {competence.libelle}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}

          {/*
            `CA-2` — la création, **signalée**. Écart assumé : elle n'est
            offerte qu'à qui détient `employes.competence.configurer`, que le
            manager n'a pas. Lui ouvrir ce droit lui aurait donné du même
            geste l'archivage et la fusion du référentiel entier (`HRP-105`),
            c'est-à-dire exactement ce que ce référentiel existe pour
            protéger. À défaut, le formulaire **dit quoi faire** plutôt que de
            se taire — un champ sans issue se lit comme une panne (`HRP-069`).
          */}
          {terme !== '' && !exacte ? (
            peutCreerUneCompetence ? (
              <Button variant="secondary" onClick={() => void creer()}>
                {t('creerCompetence', { libelle: recherche.trim() })}
              </Button>
            ) : (
              <p className="text-muted-foreground text-sm">{t('competenceAbsente')}</p>
            )
          ) : null}
        </div>
      )}
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// CA-3 — l'aperçu de faisabilité interne
// ---------------------------------------------------------------------------

function ApercuCandidats({
  competences,
}: {
  competences: readonly ExigenceSaisie[];
}): React.JSX.Element | null {
  const t = useTranslations('demandesPoste');
  /*
   * Le résultat est gardé **avec la question qu'il répond** : une réponse en
   * retard n'écrase donc pas une saisie déjà changée, et un aperçu affiché
   * sous des exigences qu'on vient de modifier décrirait autre chose que ce
   * qu'on lit (`useListe`, `useRessource`, même mécanique).
   */
  const [reponse, setReponse] = React.useState<{
    cle: string;
    apercu: ApercuCandidatsInterne;
  } | null>(null);

  /*
   * Le calcul est **demandé au serveur**, jamais refait ici : le seuil et la
   * règle de couverture sont ceux que `HRP-110` reprendra, et un second
   * calcul aurait été la vérité qu'on lit au moment de décider d'ouvrir un
   * poste (`HRP-060`, `HRP-082`, même engagement).
   *
   * La requête est **différée** : l'exigence se saisit niveau par niveau, et
   * appeler à chaque frappe aurait fait un balayage de l'effectif par
   * caractère tapé.
   */
  const requises = competences.filter((exigence) => exigence.exigence === 'REQUISE');
  const cle = requises
    .map((exigence) => `${exigence.competenceId}:${String(exigence.niveauMin)}`)
    .sort()
    .join('|');

  React.useEffect(() => {
    if (cle === '') return;

    const controleur = new AbortController();
    const minuteur = setTimeout(() => {
      apiFetch<ApercuCandidatsInterne>('/postes/demandes/previsualiser-candidats', {
        method: 'POST',
        body: {
          competences: requises.map(({ competenceId, exigence, niveauMin }) => ({
            competenceId,
            exigence,
            niveauMin,
          })),
        },
        signal: controleur.signal,
      })
        .then((apercu) => setReponse({ cle, apercu }))
        // Un aperçu qui échoue **se tait** : il renseigne, il ne conditionne
        // rien, et un bandeau rouge sur une aide ferait croire à un refus de
        // soumission (`HRP-069`, une carte en échec n'emporte pas l'écran).
        .catch(() => undefined);
    }, 400);

    return () => {
      clearTimeout(minuteur);
      controleur.abort();
    };
    // `cle` résume la population interrogée : c'est elle qui doit déclencher.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cle]);

  const apercu = reponse?.cle === cle ? reponse.apercu : null;

  if (apercu === null || apercu.candidatsCount === null) return null;

  return (
    <p role="status" className="text-sm font-medium">
      {t('apercuCandidats', {
        candidats: apercu.candidatsCount,
        effectif: apercu.effectifConsidere,
        seuil: apercu.seuilCentiemes / 100,
        requises: apercu.requisesCount,
      })}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Interne
// ---------------------------------------------------------------------------

function Section({
  titre,
  children,
}: {
  titre: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">{titre}</h2>
      {children}
    </section>
  );
}

/** La saisie, **en chaînes** : un champ vide n'est pas un zéro. */
interface Saisie {
  intitule: string;
  departementId: string;
  managerRecruteurId: string;
  typeContrat: string;
  motif: string;
  dateSouhaitee: string;
  missions: string;
  experienceMinAnnees: string;
  budgetMin: string;
  budgetMax: string;
}

function saisieDe(fiche: DemandePosteFiche | null): Saisie {
  return {
    intitule: fiche?.intitule ?? '',
    departementId: fiche?.departement.id ?? '',
    managerRecruteurId: fiche?.managerRecruteur.id ?? '',
    typeContrat: fiche?.typeContrat ?? TYPES_CONTRAT[0],
    motif: fiche?.motif ?? MOTIFS_DEMANDE_POSTE[0],
    dateSouhaitee: fiche?.dateSouhaitee ?? '',
    missions: fiche?.missions ?? '',
    experienceMinAnnees:
      fiche?.experienceMinAnnees === null || fiche?.experienceMinAnnees === undefined
        ? ''
        : String(fiche.experienceMinAnnees),
    budgetMin: fiche?.budget?.min ?? '',
    budgetMax: fiche?.budget?.max ?? '',
  };
}

function remplacer(
  competences: readonly ExigenceSaisie[],
  index: number,
  valeur: ExigenceSaisie,
): ExigenceSaisie[] {
  return competences.map((exigence, rang) => (rang === index ? valeur : exigence));
}

function vide(valeur: string): string | null {
  return valeur.trim() === '' ? null : valeur.trim();
}

function nombreOuNull(valeur: string): number | null {
  return valeur.trim() === '' ? null : Number(valeur);
}

/**
 * La provenance ne se réécrit pas (`HRP-109`) : `modifierDemandePosteSchema`
 * refuse `modeleId`, et l'envoyer quand même serait refusé par le `.strict()`.
 */
function sansModele(corps: CreerDemandePosteInput): Omit<CreerDemandePosteInput, 'modeleId'> {
  const { modeleId: _ignore, ...reste } = corps as CreerDemandePosteInput & { modeleId?: unknown };
  return reste;
}
