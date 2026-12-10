'use client';

import {
  DEMI_JOURNEES_PAR_JOUR,
  PERMISSIONS,
  RYTHME_COMPLET,
  type ChampPersonnaliseFiche,
  type ChangementDemande,
  type EmployeFiche,
  type FicheEmployeComplete,
  type GradeFiche,
  type PreRemplissageEmploye,
  type ReponseSalaire,
  type SiteFiche,
  type DepartementFiche,
  type ValeurChamp,
} from '@hrp/shared';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { ChangementEnAttente, champsEnAttente, messageChangement } from './changements-dossier';
import { messageGeneral, refusParChamp } from './commun';

/**
 * Écran `EMP-PRO-002` — créer ou modifier un dossier employé (HRP-039).
 *
 * **Un seul composant pour les deux gestes**, et ce n'est pas une économie de
 * lignes : les deux formulaires portent les mêmes sections, les mêmes
 * rattachements et les mêmes champs personnalisés. Les dédoubler ferait
 * diverger la création de la modification au premier champ ajouté — et c'est
 * toujours celui qu'on oublie de l'autre côté.
 *
 * Trois choses que cet écran **ne fait pas** :
 *
 *  • il ne protège rien. Un champ absent n'est pas un champ fermé : le
 *    serveur refuse (`HRP-017`, `HRP-035`), et c'est la seule chose qui
 *    compte ;
 *  • il ne devine aucun refus. La boucle de managers (`CA-3`) ne s'anticipe
 *    pas à l'écran — l'organigramme change sous les pieds de qui remplit le
 *    formulaire — elle se demande au serveur et s'affiche telle qu'il la
 *    nomme ;
 *  • il ne montre le **salaire** que là où il existe : sur un dossier déjà
 *    créé, et au porteur de `employes.salaire.consulter` (`CA-2`). À la
 *    création il n'y a pas de dossier à qui l'attacher, et proposer la
 *    saisie reviendrait à promettre un enregistrement qui n'aurait pas lieu.
 */

/** Sections du formulaire, dans l'ordre où elles se remplissent. */
const COORDONNEES = [
  'telephone',
  'telephonePersonnel',
  'emailPersonnel',
  'adresse',
  'codePostal',
  'ville',
  'pays',
  'contactUrgenceNom',
  'contactUrgenceLien',
  'contactUrgenceTelephone',
] as const;

type Texte = Record<string, string>;

function texteDe(valeur: unknown): string {
  return valeur === null || valeur === undefined ? '' : String(valeur);
}

/** Saisie vide → `null` : le contrat distingue « effacé » de « non touché ». */
function nullSiVide(valeur: string): string | null {
  const nettoye = valeur.trim();
  return nettoye.length === 0 ? null : nettoye;
}

/**
 * Pré-remplissage → état de saisie (`HRP-115`, `CA-1`).
 *
 * **Une proposition, pas un verrou** : tous les champs restent modifiables —
 * « le recruteur ajuste », exactement comme le modèle de fiche de poste
 * cède devant la saisie du manager (`HRP-109`). Un champ laissé vide par le
 * serveur n'est pas posé, pour ne pas écraser ce que l'écran aurait déjà.
 */
function depuisLePreRemplissage(pre: PreRemplissageEmploye | undefined): Texte {
  if (!pre) return {};
  const depart: Texte = {
    poste: pre.poste,
    departementId: pre.departementId,
    managerId: pre.managerId,
  };
  if (pre.gradeId !== null) depart['gradeId'] = pre.gradeId;
  if (pre.siteId !== null) depart['siteId'] = pre.siteId;
  return depart;
}

/** Fiche chargée → état de saisie. Une seule table de correspondance. */
function depuisLaFiche(fiche: EmployeFiche | null): Texte {
  if (!fiche) return {};
  const depart: Texte = {
    matricule: fiche.matricule,
    prenom: fiche.prenom,
    nom: fiche.nom,
    emailPro: fiche.emailPro,
    poste: fiche.poste,
    departementId: fiche.departementId,
    siteId: fiche.siteId,
    gradeId: texteDe(fiche.gradeId),
    managerId: texteDe(fiche.managerId),
    dateEmbauche: fiche.dateEmbauche,
  };
  for (const cle of COORDONNEES) depart[cle] = texteDe(fiche[cle]);
  return depart;
}

export function FormulaireEmploye({
  employeId,
  demandePosteId,
}: {
  employeId?: string;
  /**
   * `HRP-115`, `CA-1` — la demande de poste dont ce dossier est issu.
   *
   * **Le pré-remplissage est demandé au serveur** et non reconstitué depuis
   * la liste des postes : c'est lui qui refuse un poste non pourvu, et c'est
   * lui aussi qui sait d'où viennent le grade (la fiche de poste source) et
   * le site (le manager recruteur), que la demande ne porte pas
   * (`HRP-107`, même arbitrage).
   */
  demandePosteId?: string;
}): React.JSX.Element {
  const t = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();

  const creation = employeId === undefined;
  const peutLireSalaire = permissions.has(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);
  const peutEcrireSalaire = permissions.has(PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER);

  const [version, setVersion] = React.useState(0);

  const fiche = useRessource<FicheEmployeComplete>(creation ? null : `/employes/${employeId}`, 0);
  const preRemplissage = useRessource<PreRemplissageEmploye>(
    creation && demandePosteId !== undefined
      ? `/postes/demandes/${demandePosteId}/pre-remplissage-employe`
      : null,
    0,
  );
  const sites = useListe<SiteFiche>('/sites', 0);
  const departements = useListe<DepartementFiche>('/departements', 0);
  const grades = useListe<GradeFiche>('/grades', 0);
  const champs = useListe<ChampPersonnaliseFiche>('/champs-personnalises', 0);
  const collegues = useListe<EmployeFiche>('/employes', 0);
  const salaire = useRessource<ReponseSalaire>(
    !creation && peutLireSalaire ? `/employes/${employeId}/salaire` : null,
    version,
  );

  if (!creation && fiche.chargement) return <p role="status">{t('chargement')}</p>;
  if (!creation && fiche.erreur) return <p role="alert">{tErreurs(fiche.erreur)}</p>;
  /*
   * On attend le pré-remplissage avant de monter la saisie : l'injecter
   * après coup aurait demandé un effet de synchronisation, qui écrase la
   * frappe en cours — c'est exactement ce que la clé de remontage évite
   * depuis `HRP-039`.
   */
  if (preRemplissage.chargement) return <p role="status">{t('chargement')}</p>;
  if (preRemplissage.erreur) return <p role="alert">{tErreurs(preRemplissage.erreur)}</p>;

  const charge = fiche.valeur?.employe ?? null;
  const courant = salaire.valeur?.salaire ?? null;

  return (
    <>
      {/*
        La **clé** porte le dossier chargé : elle réamorce la saisie quand la
        fiche change, sans effet de synchronisation. Un effet qui recopierait
        la fiche dans l'état à chaque rendu écraserait la frappe en cours.
      */}
      <Saisie
        key={charge?.id ?? demandePosteId ?? 'nouveau'}
        {...(employeId ? { employeId } : {})}
        {...(preRemplissage.valeur ? { preRemplissage: preRemplissage.valeur } : {})}
        fiche={charge}
        sites={sites.items}
        departements={departements.items}
        grades={grades.items}
        champs={champs.items.filter((champ) => champ.statut === 'ACTIVE')}
        collegues={collegues.items}
      />

      {/*
        Hors du formulaire : le salaire a sa propre ressource, sa propre
        permission et sa propre entrée d'audit. L'enregistrer avec le reste
        ferait d'une correction de numéro de téléphone une écriture sur le
        salaire — et d'un refus de salaire l'échec de tout le reste.
      */}
      {!creation && peutLireSalaire ? (
        <SectionSalaire
          key={courant ? `${courant.effetAu}#${courant.montant}` : 'sans-salaire'}
          employeId={employeId}
          salaire={courant}
          modifiable={peutEcrireSalaire}
          onEnregistre={() => setVersion((n) => n + 1)}
        />
      ) : null}
    </>
  );
}

interface SaisieProps {
  employeId?: string;
  preRemplissage?: PreRemplissageEmploye;
  fiche: EmployeFiche | null;
  sites: readonly SiteFiche[];
  departements: readonly DepartementFiche[];
  grades: readonly GradeFiche[];
  champs: readonly ChampPersonnaliseFiche[];
  collegues: readonly EmployeFiche[];
}

function Saisie({
  employeId,
  preRemplissage,
  fiche,
  sites,
  departements,
  grades,
  champs,
  collegues,
}: SaisieProps): React.JSX.Element {
  const t = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');
  const tChangements = useTranslations('changementsDossier');
  const router = useRouter();
  // Relit le bandeau des quatre yeux après chaque enregistrement.
  const [versionChangement, setVersionChangement] = React.useState(0);

  const creation = employeId === undefined;
  /*
   * `CA-3` de `HRP-040` : sans `employes.coordonnees.consulter`, le serveur ne
   * renvoie pas ces clés. La section n'est pas seulement masquée, elle est
   * **absente du corps envoyé** — les afficher vides puis les renvoyer
   * effacerait des données que leur auteur n'a jamais vues.
   */
  const coordonneesOuvertes = creation || fiche?.coordonneesLisibles === true;

  const [saisie, setSaisie] = React.useState<Texte>(() => ({
    ...depuisLaFiche(fiche),
    ...depuisLePreRemplissage(preRemplissage),
  }));
  const [valeursChamps, setValeursChamps] = React.useState<Record<string, ValeurChamp>>(
    () => (fiche?.champsPersonnalises ?? {}) as Record<string, ValeurChamp>,
  );
  // Le rythme n'est pas un texte : il vit à côté de `saisie`, comme les
  // champs personnalisés, plutôt que d'être sérialisé puis relu.
  const [rythme, setRythme] = React.useState<number[]>(() => rythmeDe(fiche));
  const [refus, setRefus] = React.useState<Record<string, string>>({});
  const [bandeau, setBandeau] = React.useState<string | null>(null);
  const [succes, setSucces] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const poser = (cle: string, valeur: string): void =>
    setSaisie((precedent) => ({ ...precedent, [cle]: valeur }));

  /** Les autres dossiers : un employé ne figure pas dans sa propre liste de managers. */
  const managers = collegues.filter((collegue) => collegue.id !== employeId);

  async function enregistrer(evenement: React.FormEvent): Promise<void> {
    evenement.preventDefault();
    setEnCours(true);
    setRefus({});
    setBandeau(null);
    setSucces(null);

    const corps: Record<string, unknown> = {
      prenom: saisie['prenom'] ?? '',
      nom: saisie['nom'] ?? '',
      emailPro: saisie['emailPro'] ?? '',
      poste: saisie['poste'] ?? '',
      departementId: saisie['departementId'] ?? '',
      siteId: saisie['siteId'] ?? '',
      gradeId: nullSiVide(saisie['gradeId'] ?? ''),
      managerId: nullSiVide(saisie['managerId'] ?? ''),
      champsPersonnalises: valeursChamps,
      rythmeTravail: rythme,
      ...(coordonneesOuvertes
        ? Object.fromEntries(COORDONNEES.map((cle) => [cle, nullSiVide(saisie[cle] ?? '')]))
        : {}),
      // Ni le matricule ni la date d'embauche ne se modifient : le premier est
      // la référence que citent les imports et les dossiers, la seconde est un
      // fait. Ils ne partent donc qu'à la création.
      ...(creation
        ? {
            matricule: saisie['matricule'] ?? '',
            dateEmbauche: saisie['dateEmbauche'] ?? '',
            /*
             * `CA-3` — le rattachement voyage avec la création et non par un
             * second appel : un dossier créé puis non rattaché est l'état
             * qu'on ne rattrape qu'à la main, et le serveur l'écrit dans la
             * transaction de la création (`HRP-088`).
             */
            ...(preRemplissage ? { demandePosteId: preRemplissage.demandeId } : {}),
          }
        : {}),
    };

    try {
      const enregistre = await apiFetch<EmployeFiche & Partial<ChangementDemande>>(
        creation ? '/employes' : `/employes/${employeId}`,
        { method: creation ? 'POST' : 'PATCH', body: corps },
      );
      if (creation) {
        /*
         * La provenance **suit** le dossier créé (`HRP-115`, `CA-5`) : c'est
         * sur sa fiche que les compétences du poste se confirment, une par
         * une. La perdre ici aurait obligé à rouvrir la demande pour les
         * retrouver.
         */
        router.push(
          preRemplissage
            ? `/employes/${enregistre.id}/modifier?demandePosteId=${preRemplissage.demandeId}`
            : `/employes/${enregistre.id}/modifier`,
        );
      } else {
        // Réamorcé depuis la **réponse** et non depuis la saisie : le serveur
        // normalise (majuscules, espaces), et garder la frappe à l'écran
        // laisserait croire que ce qui est en base est ce qu'on a tapé.
        setSaisie(depuisLaFiche(enregistre));
        setValeursChamps((enregistre.champsPersonnalises ?? {}) as Record<string, ValeurChamp>);
        setRythme(rythmeDe(enregistre));
        /*
         * Quatre yeux : poste, département, site, grade et manager ne sont pas
         * appliqués, ils attendent un autre responsable. La fiche relue les
         * remet donc à leur valeur d'avant, et le message **dit pourquoi** —
         * sans lui, la saisie « disparue » se lirait comme une perte.
         */
        const changement = enregistre.changement ?? null;
        setSucces(
          changement === null
            ? t('succes.modifie')
            : t('succes.demandeEnvoyee', { champs: champsEnAttente(changement, tChangements) }),
        );
        setVersionChangement((n) => n + 1);
      }
    } catch (cause) {
      const refusChangement = messageChangement(cause, tChangements);
      setRefus(refusChangement === null ? refusParChamp(cause, t) : {});
      setBandeau(refusChangement ?? messageGeneral(cause, t, tErreurs));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <form onSubmit={enregistrer} className="space-y-8" noValidate>
      {bandeau ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {bandeau}
        </p>
      ) : null}
      {succes ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {succes}
        </p>
      ) : null}

      {employeId ? (
        <ChangementEnAttente employeId={employeId} version={versionChangement} />
      ) : null}

      {/*
        D'où vient ce formulaire. **Dit et non deviné** : un formulaire
        pré-rempli sans un mot se lit comme une erreur de saisie de
        quelqu'un d'autre. Les compétences du poste sont nommées ici plutôt
        que posées sur le dossier : le référentiel se remplit par le manager
        ou par l'intéressé (`HRP-105`), et les inscrire d'office aurait
        affirmé un niveau que personne n'a observé.
      */}
      {preRemplissage ? (
        <section
          aria-labelledby="pre-remplissage"
          className="border-border bg-muted/40 space-y-2 rounded-md border px-3 py-2 text-sm"
        >
          <h2 id="pre-remplissage" className="font-medium">
            {t('preRemplissage.titre', { intitule: preRemplissage.intitule })}
          </h2>
          <p className="text-muted-foreground">{t('preRemplissage.explication')}</p>
          {preRemplissage.competences.length > 0 ? (
            <p className="text-muted-foreground">
              {t('preRemplissage.competences', {
                liste: preRemplissage.competences.map((c) => c.libelle).join(', '),
              })}
            </p>
          ) : null}
        </section>
      ) : null}

      <Section titre={t('sections.identite')}>
        <FormField id="matricule" label={t('champs.matricule')} required error={refus['matricule']}>
          <Input
            value={saisie['matricule'] ?? ''}
            onChange={(evenement) => poser('matricule', evenement.target.value)}
            // Référence stable : il se corrige par une reprise de dossier, pas
            // par une frappe dans un formulaire.
            disabled={!creation}
          />
        </FormField>
        <FormField id="prenom" label={t('champs.prenom')} required error={refus['prenom']}>
          <Input
            value={saisie['prenom'] ?? ''}
            onChange={(evenement) => poser('prenom', evenement.target.value)}
          />
        </FormField>
        <FormField id="nom" label={t('champs.nom')} required error={refus['nom']}>
          <Input
            value={saisie['nom'] ?? ''}
            onChange={(evenement) => poser('nom', evenement.target.value)}
          />
        </FormField>
        <FormField id="emailPro" label={t('champs.emailPro')} required error={refus['emailPro']}>
          <Input
            type="email"
            value={saisie['emailPro'] ?? ''}
            onChange={(evenement) => poser('emailPro', evenement.target.value)}
          />
        </FormField>
      </Section>

      <Section titre={t('sections.contrat')}>
        <FormField id="poste" label={t('champs.poste')} required error={refus['poste']}>
          <Input
            value={saisie['poste'] ?? ''}
            onChange={(evenement) => poser('poste', evenement.target.value)}
          />
        </FormField>
        <FormField
          id="dateEmbauche"
          label={t('champs.dateEmbauche')}
          required
          error={refus['dateEmbauche']}
        >
          <Input
            type="date"
            value={saisie['dateEmbauche'] ?? ''}
            onChange={(evenement) => poser('dateEmbauche', evenement.target.value)}
            disabled={!creation}
          />
        </FormField>
        <RythmeTravail valeur={rythme} onChange={setRythme} erreur={refus['rythmeTravail']} />
      </Section>

      <Section titre={t('sections.rattachement')}>
        <Choix
          id="departementId"
          label={t('champs.departement')}
          required
          erreur={refus['departementId']}
          valeur={saisie['departementId'] ?? ''}
          onChange={(valeur) => poser('departementId', valeur)}
          options={departements.map((item) => ({ valeur: item.id, libelle: item.nom }))}
          vide={t('choix.aucun')}
        />
        <Choix
          id="siteId"
          label={t('champs.site')}
          required
          erreur={refus['siteId']}
          valeur={saisie['siteId'] ?? ''}
          onChange={(valeur) => poser('siteId', valeur)}
          options={sites.map((item) => ({ valeur: item.id, libelle: item.nom }))}
          vide={t('choix.aucun')}
        />
        <Choix
          id="gradeId"
          label={t('champs.grade')}
          erreur={refus['gradeId']}
          valeur={saisie['gradeId'] ?? ''}
          onChange={(valeur) => poser('gradeId', valeur)}
          options={grades.map((item) => ({ valeur: item.id, libelle: item.nom }))}
          vide={t('choix.aucun')}
        />
        <Choix
          id="managerId"
          label={t('champs.manager')}
          erreur={refus['managerId']}
          valeur={saisie['managerId'] ?? ''}
          onChange={(valeur) => poser('managerId', valeur)}
          options={managers.map((item) => ({
            valeur: item.id,
            libelle: `${item.prenom} ${item.nom}`,
          }))}
          vide={t('choix.sansManager')}
        />
      </Section>

      {coordonneesOuvertes ? (
        <Section titre={t('sections.coordonnees')}>
          {COORDONNEES.map((cle) => (
            <FormField key={cle} id={cle} label={t(`champs.${cle}`)} error={refus[cle]}>
              <Input
                value={saisie[cle] ?? ''}
                onChange={(evenement) => poser(cle, evenement.target.value)}
              />
            </FormField>
          ))}
        </Section>
      ) : null}

      {champs.length > 0 ? (
        <Section titre={t('sections.champsPersonnalises')}>
          {champs.map((champ) => (
            <ChampPersonnalise
              key={champ.id}
              champ={champ}
              valeur={valeursChamps[champ.code] ?? null}
              erreur={refus[champ.code]}
              onChange={(valeur) =>
                setValeursChamps((precedent) => ({ ...precedent, [champ.code]: valeur }))
              }
            />
          ))}
        </Section>
      ) : null}

      <div className="flex gap-3">
        <Button type="submit" disabled={enCours}>
          {creation ? t('actions.creer') : t('actions.enregistrer')}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Éléments
// ---------------------------------------------------------------------------

function Section({
  titre,
  children,
}: {
  titre: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <fieldset className="border-border space-y-4 rounded-md border p-4">
      <legend className="px-1 text-sm font-semibold">{titre}</legend>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

const CLASSE_CHOIX = 'border-input bg-background h-10 w-full rounded-md border px-3 text-sm';

/**
 * Le rythme d'une fiche, ou la semaine de cinq jours pleines.
 *
 * Le défaut est posé ici et non à l'affichage : un `undefined` qui
 * descendrait jusqu'aux listes déroulantes ferait tomber le formulaire
 * entier, alors qu'il ne s'agit que d'un dossier sans rythme connu.
 */
function rythmeDe(fiche: EmployeFiche | null): number[] {
  const rythme = fiche?.rythmeTravail;
  return Array.isArray(rythme) && rythme.length > 0 ? [...rythme] : [...RYTHME_COMPLET];
}

/** Les jours de la semaine, du lundi au dimanche — l'ordre du tableau. */
const JOURS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'] as const;

/**
 * Rythme de travail (`HRP-059`).
 *
 * Sept listes déroulantes et non sept cases à cocher : une case ne sait dire
 * que « travaillé » ou « non », et la semaine de quatre jours et demi existe.
 * Chaque jour porte son propre libellé visible — un en-tête de colonne seul
 * laisserait un lecteur d'écran annoncer sept fois le même champ.
 */
function RythmeTravail({
  valeur,
  onChange,
  erreur,
}: {
  valeur: readonly number[];
  onChange: (valeur: number[]) => void;
  erreur?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('employes');
  const idDescription = React.useId();

  const poser = (index: number, demiJournees: number): void => {
    const suivant = [...valeur];
    suivant[index] = demiJournees;
    onChange(suivant);
  };

  return (
    <fieldset className="space-y-2 sm:col-span-2">
      <legend className="text-sm font-medium">{t('champs.rythmeTravail')}</legend>
      <p id={idDescription} className="text-muted-foreground text-xs">
        {t('rythme.description')}
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {JOURS.map((jour, index) => (
          <label key={jour} className="space-y-1 text-xs">
            <span className="block">{t(`rythme.jours.${jour}`)}</span>
            <select
              className={CLASSE_CHOIX}
              aria-describedby={idDescription}
              value={String(valeur[index] ?? 0)}
              onChange={(evenement) => poser(index, Number(evenement.target.value))}
            >
              {Array.from({ length: DEMI_JOURNEES_PAR_JOUR + 1 }, (_, demi) => (
                <option key={demi} value={demi}>
                  {t(`rythme.valeurs.${demi}`)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {erreur ? (
        <p role="alert" className="text-destructive text-xs">
          {erreur}
        </p>
      ) : null}
    </fieldset>
  );
}

function Choix({
  id,
  label,
  required = false,
  erreur,
  valeur,
  onChange,
  options,
  vide,
}: {
  id: string;
  label: string;
  required?: boolean;
  erreur?: string | undefined;
  valeur: string;
  onChange: (valeur: string) => void;
  options: readonly { valeur: string; libelle: string }[];
  vide: string;
}): React.JSX.Element {
  return (
    <FormField id={id} label={label} required={required} error={erreur}>
      <select
        className={CLASSE_CHOIX}
        value={valeur}
        onChange={(evenement) => onChange(evenement.target.value)}
      >
        <option value="">{vide}</option>
        {options.map((option) => (
          <option key={option.valeur} value={option.valeur}>
            {option.libelle}
          </option>
        ))}
      </select>
    </FormField>
  );
}

/**
 * Un champ personnalisé, rendu selon son type (`HRP-035`).
 *
 * Les champs **sensibles** que l'appelant n'a pas le droit de lire ne
 * figurent pas dans la liste : l'API les a retirés, et non masqués. L'écran
 * n'a donc rien à cacher lui-même — il affiche ce qu'il a reçu.
 */
function ChampPersonnalise({
  champ,
  valeur,
  erreur,
  onChange,
}: {
  champ: ChampPersonnaliseFiche;
  valeur: ValeurChamp;
  erreur?: string | undefined;
  onChange: (valeur: ValeurChamp) => void;
}): React.JSX.Element {
  const id = `champ-${champ.code}`;

  if (champ.type === 'BOOLEAN') {
    return (
      <FormField id={id} label={champ.libelle} required={champ.obligatoire} error={erreur}>
        <input
          type="checkbox"
          checked={valeur === true}
          onChange={(evenement) => onChange(evenement.target.checked)}
        />
      </FormField>
    );
  }

  if (champ.type === 'LIST') {
    return (
      <FormField id={id} label={champ.libelle} required={champ.obligatoire} error={erreur}>
        <select
          className={CLASSE_CHOIX}
          value={valeur === null ? '' : String(valeur)}
          onChange={(evenement) => onChange(nullSiVide(evenement.target.value))}
        >
          <option value="" />
          {champ.valeursPossibles.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </FormField>
    );
  }

  const type = champ.type === 'NUMBER' ? 'number' : champ.type === 'DATE' ? 'date' : 'text';

  return (
    <FormField id={id} label={champ.libelle} required={champ.obligatoire} error={erreur}>
      <Input
        type={type}
        value={valeur === null ? '' : String(valeur)}
        onChange={(evenement) => {
          const brut = evenement.target.value;
          if (champ.type === 'NUMBER') onChange(brut === '' ? null : Number(brut));
          else onChange(nullSiVide(brut));
        }}
      />
    </FormField>
  );
}

/**
 * Section salaire (`CA-2`).
 *
 * Sa propre ressource, son propre enregistrement, sa propre erreur : un refus
 * sur le salaire ne doit pas faire échouer la correction d'une adresse, et
 * réciproquement.
 */
function SectionSalaire({
  employeId,
  salaire,
  modifiable,
  onEnregistre,
}: {
  employeId: string;
  salaire: { montant: string; devise: string; effetAu: string } | null;
  modifiable: boolean;
  onEnregistre: () => void;
}): React.JSX.Element {
  const t = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');

  // L'état naît des props **une fois** : le parent remonte la section par sa
  // clé quand le salaire change, plutôt qu'un effet qui recopierait la
  // ressource à chaque rendu et effacerait une saisie en cours.
  const [montant, setMontant] = React.useState(salaire?.montant ?? '');
  const [devise, setDevise] = React.useState(salaire?.devise ?? 'TND');
  const [effetAu, setEffetAu] = React.useState(salaire?.effetAu ?? '');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  async function poserLeSalaire(): Promise<void> {
    setEnCours(true);
    setErreur(null);
    try {
      await apiFetch(`/employes/${employeId}/salaire`, {
        method: 'PUT',
        body: { montant, devise, effetAu },
      });
      onEnregistre();
    } catch (cause) {
      setErreur(messageGeneral(cause, t, tErreurs));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <fieldset className="border-border space-y-4 rounded-md border p-4">
      <legend className="px-1 text-sm font-semibold">{t('sections.salaire')}</legend>

      {erreur ? (
        <p role="alert" className="text-destructive-on-surface text-sm">
          {erreur}
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <FormField id="salaire-montant" label={t('champs.montant')} required>
          <Input
            value={montant}
            onChange={(evenement) => setMontant(evenement.target.value)}
            disabled={!modifiable}
            inputMode="decimal"
          />
        </FormField>
        <FormField id="salaire-devise" label={t('champs.devise')} required>
          <Input
            value={devise}
            onChange={(evenement) => setDevise(evenement.target.value)}
            disabled={!modifiable}
          />
        </FormField>
        <FormField id="salaire-effet" label={t('champs.effetAu')} required>
          <Input
            type="date"
            value={effetAu}
            onChange={(evenement) => setEffetAu(evenement.target.value)}
            disabled={!modifiable}
          />
        </FormField>
      </div>

      {modifiable ? (
        <Button type="button" variant="outline" disabled={enCours} onClick={poserLeSalaire}>
          {t('actions.enregistrerSalaire')}
        </Button>
      ) : (
        <p role="note" className="text-muted-foreground text-sm">
          {t('salaireLectureSeule')}
        </p>
      )}
    </fieldset>
  );
}
