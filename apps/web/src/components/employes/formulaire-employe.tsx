'use client';

import {
  DEMI_JOURNEES_PAR_JOUR,
  GENRES,
  PERMISSIONS,
  REGIMES_HORAIRES,
  RYTHME_COMPLET,
  bornesEmbauche,
  cleLibelle,
  rythmePourRegime,
  type ChangementDemande,
  type DepartementFiche,
  type EmployeFiche,
  type EquipeFiche,
  type FicheEmployeComplete,
  type GradeFiche,
  type PreRemplissageEmploye,
  type RegimeHoraire,
  type ReponseSalaire,
  type RoleRhFiche,
  type SiteFiche,
} from '@hrp/shared';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ChampCode } from '@/components/common/champ-code';
import { FormField } from '@/components/common/form-field';
import { SelecteurDevise, SelecteurPays, SelecteurVille } from '@/components/common/lieu';
import { useListe, useRessource } from '@/components/common/ressources';
import { SelecteurAjout, type OptionListe } from '@/components/common/selecteur-ajout';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ChangementEnAttente, champsEnAttente, messageChangement } from './changements-dossier';
import { messageDErreur } from '@/components/organisation/commun';
import { messageGeneral, refusParChamp } from './commun';

/**
 * Écran `EMP-PRO-002` — créer ou modifier un dossier employé (HRP-039).
 *
 * **Un seul composant pour les deux gestes**, et ce n'est pas une économie de
 * lignes : les deux formulaires portent les mêmes sections et les mêmes
 * rattachements. Les dédoubler ferait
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
  'pays',
  'ville',
  'contactUrgenceNom',
  'contactUrgenceLien',
  'contactUrgenceTelephone',
] as const;

/** Liens proposés pour le contact d'urgence ; on peut en écrire un autre. */
const LIENS_CONTACT: readonly string[] = [
  'Conjoint(e)',
  'Père',
  'Mère',
  'Enfant',
  'Frère',
  'Sœur',
  'Ami(e)',
];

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
    equipeId: texteDe(fiche.equipeId),
    roleId: texteDe(fiche.roleId),
    siteId: fiche.siteId,
    gradeId: texteDe(fiche.gradeId),
    managerId: texteDe(fiche.managerId),
    dateEmbauche: fiche.dateEmbauche,
    regimeHeures: texteDe(fiche.regimeHeures),
    genre: texteDe(fiche.genre),
    dateNaissance: texteDe(fiche.dateNaissance),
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
  // Archivés compris : le rattachement d'un ancien dossier reste nommé.
  const sites = useListe<SiteFiche>('/sites?inclureArchives=true', 0);
  const departements = useListe<DepartementFiche>('/departements?inclureArchives=true', 0);
  const equipes = useListe<EquipeFiche>('/equipes?inclureArchives=true', 0);
  const roles = useListe<RoleRhFiche>('/roles-rh?inclureArchives=true', 0);
  const grades = useListe<GradeFiche>('/grades?inclureArchives=true', 0);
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
        equipes={equipes.items}
        roles={roles.items}
        grades={grades.items}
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
  equipes: readonly EquipeFiche[];
  roles: readonly RoleRhFiche[];
  grades: readonly GradeFiche[];
  collegues: readonly EmployeFiche[];
}

function Saisie({
  employeId,
  preRemplissage,
  fiche,
  sites,
  departements,
  equipes,
  roles,
  grades,
  collegues,
}: SaisieProps): React.JSX.Element {
  const t = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');
  const tChangements = useTranslations('changementsDossier');
  const tStructure = useTranslations('parametres');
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

  const peutConfigurer = usePermissions().has(PERMISSIONS.ORGANISATION_STRUCTURE_CONFIGURER);
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const bornes = bornesEmbauche(aujourdhui);

  const [saisie, setSaisie] = React.useState<Texte>(() => ({
    ...(creation ? { regimeHeures: '40' } : {}),
    ...depuisLaFiche(fiche),
    ...depuisLePreRemplissage(preRemplissage),
  }));
  // Lignes créées depuis ce formulaire : elles rejoignent les listes reçues.
  const [ajouts, setAjouts] = React.useState<Ajouts>(SANS_AJOUT);
  // Le rythme n'est pas un texte : il vit à côté de `saisie`, plutôt
  // que d'être sérialisé puis relu.
  const [rythme, setRythme] = React.useState<number[]>(() => rythmeDe(fiche));
  const [refus, setRefus] = React.useState<Record<string, string>>({});
  const [bandeau, setBandeau] = React.useState<string | null>(null);
  const [succes, setSucces] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const poserTout = (valeurs: Texte): void =>
    setSaisie((precedent) => ({ ...precedent, ...valeurs }));
  const poser = (cle: string, valeur: string): void => poserTout({ [cle]: valeur });
  const lire = (cle: string): string => saisie[cle] ?? '';

  const tousDepartements = [...departements, ...ajouts.departements];
  const toutesEquipes = [...equipes, ...ajouts.equipes];
  const tousRoles = [...roles, ...ajouts.roles];
  const tousGrades = [...grades, ...ajouts.grades];
  const equipesDuDepartement = toutesEquipes.filter(
    (equipe) => equipe.departementId === lire('departementId'),
  );
  const rolesDeLEquipe = tousRoles.filter((role) => role.equipeId === lire('equipeId'));

  /** Changer de niveau vide les niveaux du dessous : ils n'en relèvent plus. */
  const choisirDepartement = (id: string): void =>
    poserTout({ departementId: id, equipeId: '', roleId: '', poste: '' });
  const choisirEquipe = (id: string): void => {
    // Un poste déjà connu (recrutement, ancien dossier) garde sa place s'il
    // correspond à un rôle de l'équipe choisie.
    const role = tousRoles.find(
      (candidat) =>
        candidat.equipeId === id &&
        candidat.statut === 'ACTIVE' &&
        cleLibelle(candidat.nom) === cleLibelle(lire('poste')),
    );
    poserTout({
      equipeId: id,
      roleId: role?.id ?? '',
      poste: role?.nom ?? (lire('roleId') === '' ? lire('poste') : ''),
    });
  };
  const choisirRole = (valeur: string): void => {
    const role = tousRoles.find((candidat) => candidat.id === valeur);
    // Sans rôle connu, la valeur **est** l'intitulé du poste.
    poserTout({ roleId: role?.id ?? '', poste: role?.nom ?? valeur });
  };

  /** Crée la ligne manquante au référentiel, puis la choisit. */
  async function ajouter<N extends keyof Ajouts>(
    niveau: N,
    corps: Record<string, string>,
    choisir: (cree: Ajouts[N][number]) => void,
  ): Promise<void> {
    const champ = CHAMP_DU_NIVEAU[niveau];
    setRefus((precedent) => ({ ...precedent, [champ]: '' }));
    try {
      const cree = await apiFetch<Ajouts[N][number]>(CHEMIN_DU_NIVEAU[niveau], {
        method: 'POST',
        body: corps,
      });
      setAjouts((precedent) => ({ ...precedent, [niveau]: [...precedent[niveau], cree] }));
      choisir(cree);
    } catch (cause) {
      setRefus((precedent) => ({
        ...precedent,
        [champ]: messageDErreur(cause, tStructure, tErreurs),
      }));
    }
  }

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
      equipeId: nullSiVide(lire('equipeId')),
      roleId: nullSiVide(lire('roleId')),
      siteId: saisie['siteId'] ?? '',
      gradeId: nullSiVide(saisie['gradeId'] ?? ''),
      managerId: nullSiVide(saisie['managerId'] ?? ''),
      rythmeTravail: rythme,
      regimeHeures: lire('regimeHeures') === '' ? null : Number(lire('regimeHeures')),
      ...(coordonneesOuvertes
        ? {
            genre: nullSiVide(lire('genre')),
            dateNaissance: nullSiVide(lire('dateNaissance')),
            ...Object.fromEntries(COORDONNEES.map((cle) => [cle, nullSiVide(lire(cle))])),
          }
        : {}),
      // Le matricule n'est jamais envoyé : le serveur l'attribue. La date
      // d'embauche est un fait, elle ne part qu'à la création.
      ...(creation
        ? {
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
            : `/employes/${enregistre.id}`,
        );
      } else {
        // Réamorcé depuis la **réponse** et non depuis la saisie : le serveur
        // normalise (majuscules, espaces), et garder la frappe à l'écran
        // laisserait croire que ce qui est en base est ce qu'on a tapé.
        setSaisie(depuisLaFiche(enregistre));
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

      {employeId ? <ChangementEnAttente employeId={employeId} version={versionChangement} /> : null}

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
        <ChampCode
          id="matricule"
          chemin="/employes/prochain-matricule"
          label={t('champs.matricule')}
          valeur={fiche?.matricule}
        />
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
        {coordonneesOuvertes ? (
          <>
            <Choix
              id="genre"
              label={t('champs.genre')}
              erreur={refus['genre']}
              valeur={lire('genre')}
              onChange={(valeur) => poser('genre', valeur)}
              options={GENRES.map((genre) => ({
                value: genre,
                label: t(`genres.${genre.toLowerCase()}`),
              }))}
              vide={t('choix.aucun')}
            />
            <FormField
              id="dateNaissance"
              label={t('champs.dateNaissance')}
              error={refus['dateNaissance']}
            >
              <Input
                type="date"
                max={aujourdhui}
                value={lire('dateNaissance')}
                onChange={(evenement) => poser('dateNaissance', evenement.target.value)}
              />
            </FormField>
          </>
        ) : null}
      </Section>

      <Section titre={t('sections.contrat')}>
        <FormField
          id="departementId"
          label={t('champs.departement')}
          required
          error={refus['departementId']}
        >
          <SelecteurAjout
            value={lire('departementId')}
            options={optionsDe(tousDepartements, lire('departementId'))}
            dejaPris={tousDepartements.map((ligne) => ligne.nom)}
            onChange={choisirDepartement}
            onAjouter={
              peutConfigurer
                ? (nom) => ajouter('departements', { nom }, (cree) => choisirDepartement(cree.id))
                : undefined
            }
          />
        </FormField>
        <FormField required id="equipeId" label={t('champs.equipe')} error={refus['equipeId']}>
          <SelecteurAjout
            value={lire('equipeId')}
            options={optionsDe(equipesDuDepartement, lire('equipeId'))}
            dejaPris={equipesDuDepartement.map((ligne) => ligne.nom)}
            placeholder={lire('departementId') === '' ? t('choix.departementDAbord') : undefined}
            disabled={lire('departementId') === ''}
            onChange={choisirEquipe}
            onAjouter={
              peutConfigurer
                ? (nom) =>
                    ajouter('equipes', { nom, departementId: lire('departementId') }, (cree) =>
                      choisirEquipe(cree.id),
                    )
                : undefined
            }
          />
        </FormField>
        <FormField
          id="roleId"
          label={t('champs.role')}
          required
          error={refus['roleId'] || refus['poste']}
        >
          <SelecteurAjout
            value={lire('roleId') || lire('poste')}
            options={optionsDe(rolesDeLEquipe, lire('roleId'))}
            dejaPris={rolesDeLEquipe.map((ligne) => ligne.nom)}
            placeholder={lire('equipeId') === '' ? t('choix.equipeDAbord') : undefined}
            // Qui ne configure pas la structure peut encore écrire l'intitulé
            // du poste ; les autres passent par une équipe et un rôle.
            disabled={lire('departementId') === '' || (peutConfigurer && lire('equipeId') === '')}
            onChange={choisirRole}
            onAjouter={
              peutConfigurer
                ? (nom) =>
                    ajouter('roles', { nom, equipeId: lire('equipeId') }, (cree) =>
                      poserTout({ roleId: cree.id, poste: cree.nom }),
                    )
                : (nom) => poserTout({ roleId: '', poste: nom })
            }
          />
        </FormField>
        <FormField id="gradeId" label={t('champs.grade')} error={refus['gradeId']}>
          <SelecteurAjout
            value={lire('gradeId')}
            options={optionsDe(tousGrades, lire('gradeId'))}
            dejaPris={tousGrades.map((ligne) => ligne.nom)}
            onChange={(valeur) => poser('gradeId', valeur)}
            onAjouter={
              peutConfigurer
                ? (nom) => ajouter('grades', { nom }, (cree) => poser('gradeId', cree.id))
                : undefined
            }
          />
        </FormField>
        <FormField
          id="dateEmbauche"
          label={t('champs.dateEmbauche')}
          required
          error={refus['dateEmbauche']}
          hint={creation ? t('aides.dateEmbauche', { annee: bornes.max.slice(0, 4) }) : undefined}
        >
          <Input
            type="date"
            {...(creation ? { min: bornes.min, max: bornes.max } : {})}
            value={saisie['dateEmbauche'] ?? ''}
            onChange={(evenement) => poser('dateEmbauche', evenement.target.value)}
            disabled={!creation}
          />
        </FormField>
        <FormField id="regimeHeures" label={t('champs.regimeHeures')} error={refus['regimeHeures']}>
          <Select
            value={lire('regimeHeures')}
            onChange={(evenement) => {
              const valeur = evenement.target.value;
              poser('regimeHeures', valeur);
              // Le régime propose ses jours ; on les ajuste ensuite.
              if (valeur !== '') setRythme([...rythmePourRegime(Number(valeur) as RegimeHoraire)]);
            }}
          >
            <option value="">{t('choix.aucun')}</option>
            {REGIMES_HORAIRES.map((heures) => (
              <option key={heures} value={heures}>
                {t('regime', { heures })}
              </option>
            ))}
          </Select>
        </FormField>
        <RythmeTravail valeur={rythme} onChange={setRythme} erreur={refus['rythmeTravail']} />
      </Section>

      <Section titre={t('sections.rattachement')}>
        <Choix
          id="siteId"
          label={t('champs.site')}
          required
          erreur={refus['siteId']}
          valeur={saisie['siteId'] ?? ''}
          onChange={(valeur) => poser('siteId', valeur)}
          options={optionsDe(sites, lire('siteId'))}
          vide={t('choix.aucun')}
        />
        <Choix
          id="managerId"
          label={t('champs.manager')}
          erreur={refus['managerId']}
          valeur={saisie['managerId'] ?? ''}
          onChange={(valeur) => poser('managerId', valeur)}
          options={managers.map((item) => ({
            value: item.id,
            label: `${item.prenom} ${item.nom} — ${item.poste}`,
          }))}
          vide={t('choix.sansManager')}
        />
      </Section>

      {coordonneesOuvertes ? (
        <Section titre={t('sections.coordonnees')}>
          {COORDONNEES.map((cle) => (
            <FormField key={cle} id={cle} label={t(`champs.${cle}`)} error={refus[cle]}>
              {cle === 'pays' ? (
                <SelecteurPays
                  value={lire('pays')}
                  onChange={(pays) => poserTout({ pays, ville: '' })}
                />
              ) : cle === 'ville' ? (
                <SelecteurVille
                  pays={lire('pays')}
                  value={lire('ville')}
                  onChange={(ville) => poser('ville', ville)}
                />
              ) : cle === 'contactUrgenceLien' ? (
                <SelecteurAjout
                  value={lire(cle)}
                  options={LIENS_CONTACT.map((lien) => ({ value: lien, label: lien }))}
                  onChange={(lien) => poser(cle, lien)}
                  onAjouter={(lien) => poser(cle, lien)}
                />
              ) : (
                <Input
                  type={
                    cle === 'emailPersonnel' ? 'email' : /telephone/i.test(cle) ? 'tel' : 'text'
                  }
                  value={lire(cle)}
                  onChange={(evenement) => poser(cle, evenement.target.value)}
                />
              )}
            </FormField>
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
    <fieldset className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4">
      <legend className="px-1 text-sm font-semibold">{titre}</legend>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

interface Ajouts {
  departements: readonly DepartementFiche[];
  equipes: readonly EquipeFiche[];
  roles: readonly RoleRhFiche[];
  grades: readonly GradeFiche[];
}

const SANS_AJOUT: Ajouts = { departements: [], equipes: [], roles: [], grades: [] };

const CHEMIN_DU_NIVEAU: Readonly<Record<keyof Ajouts, string>> = {
  departements: '/departements',
  equipes: '/equipes',
  roles: '/roles-rh',
  grades: '/grades',
};

const CHAMP_DU_NIVEAU: Readonly<Record<keyof Ajouts, string>> = {
  departements: 'departementId',
  equipes: 'equipeId',
  roles: 'roleId',
  grades: 'gradeId',
};

/** Les lignes actives, plus celle que le dossier porte déjà. */
function optionsDe(
  lignes: readonly { id: string; nom: string; statut: string }[],
  courante: string,
): OptionListe[] {
  return lignes
    .filter((ligne) => ligne.statut === 'ACTIVE' || ligne.id === courante)
    .map((ligne) => ({ value: ligne.id, label: ligne.nom }));
}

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
 * Jours travaillés (`HRP-059`) : sept boutons à bascule, plusieurs actifs à la
 * fois. Une demi-journée déjà enregistrée reste affichée comme telle tant
 * qu'on ne touche pas à son jour.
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

  const basculer = (index: number): void => {
    const suivant = [...valeur];
    suivant[index] = (suivant[index] ?? 0) > 0 ? 0 : DEMI_JOURNEES_PAR_JOUR;
    onChange(suivant);
  };

  return (
    <fieldset className="space-y-2 sm:col-span-2">
      <legend className="text-sm font-medium">{t('champs.rythmeTravail')}</legend>
      <p id={idDescription} className="text-muted-foreground text-xs">
        {t('rythme.description')}
      </p>
      <div className="flex flex-wrap gap-2">
        {JOURS.map((jour, index) => {
          const demiJournees = valeur[index] ?? 0;
          return (
            <button
              key={jour}
              type="button"
              aria-pressed={demiJournees > 0}
              aria-describedby={idDescription}
              onClick={() => basculer(index)}
              className={cn(
                'focus-visible:ring-ring rounded-full border px-4 py-2 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none',
                demiJournees > 0
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'border-input bg-background text-muted-foreground hover:bg-muted',
              )}
            >
              {demiJournees === 1
                ? t('rythme.matin', { jour: t(`rythme.jours.${jour}`) })
                : t(`rythme.jours.${jour}`)}
            </button>
          );
        })}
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
  options: readonly OptionListe[];
  vide: string;
}): React.JSX.Element {
  return (
    <FormField id={id} label={label} required={required} error={erreur}>
      <Select value={valeur} onChange={(evenement) => onChange(evenement.target.value)}>
        <option value="">{vide}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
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
    <fieldset className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4">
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
          <SelecteurDevise value={devise} onChange={setDevise} disabled={!modifiable} />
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
