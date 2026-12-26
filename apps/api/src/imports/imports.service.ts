import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  COLONNES_IMPORT,
  MATRICULE_EXEMPLE,
  cleLibelle,
  type Genre,
  REFUS_IMPORT,
  STATUT_INITIAL,
  analyserCsv,
  type FichierAnalyse,
  champsManquants,
  correspondanceAutomatique,
  decoder,
  detecterLEncodage,
  detecterLesBoucles,
  PREFIXES_CODE,
  prochainCode,
  importable,
  ligneImportSchema,
  rythmePourRegime,
  AVERTISSEMENTS_IMPORT,
  lignesEnErreur,
  managerAttendable,
  naissanceCoherente,
  type Correspondance,
  type ErreurLigne,
  type ImportOptions,
  type LigneApercu,
  type LigneImport,
  type RapportImport,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { contexteAuditCourant } from '../common/audit/audit-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { attribuerCode } from '../common/codes';
import { estUnClasseurAncien, estUneArchive, lireXlsx } from '../common/xlsx';
import { cheminDeBoucle } from '../common/hierarchie';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { EmployesService } from '../employes/employes.service';
import type { ClientTransactionDossier, SuiteDeDossier } from '../employes/evenements';
import {
  verifierBoucleManager,
  verrouillerLaHierarchie,
  type ClientSql,
} from '../employes/manager-boucle';
import { PrismaService } from '../prisma/prisma.service';
import { InvitationService } from '../users/invitation.service';

/**
 * Import en masse des employés (HRP-047).
 *
 * `TST-030` tient en une phrase : **aucune importation partielle
 * silencieuse**. Tout est validé avant d'écrire, et une seule erreur suffit à
 * ne rien écrire du tout. L'utilisateur corrige son fichier et recommence ; il
 * ne cherche jamais ce qui est passé et ce qui ne l'est pas.
 *
 * La difficulté réelle n'est pas la validation ligne à ligne — le schéma du
 * dossier la fait déjà — mais le **lien manager** : le fichier désigne des
 * personnes par matricule ou par adresse, dont certaines n'existent pas encore.
 * La résolution se fait donc en deux temps, et la détection de boucle sur le
 * **lot entier**, avant toute écriture.
 */

/** Le client de transaction, vu par ce service. */
type ClientImport = Pick<PrismaService['db'], 'employee'>;

/** Référentiel de l'entreprise, chargé une fois par analyse. */
interface Referentiel {
  /** Code **et** nom normalisés → identifiant, pour chaque entité de structure. */
  departements: Map<string, string>;
  sites: Map<string, string>;
  grades: Map<string, string>;
  /** « département|équipe » → identifiant. */
  equipes: Map<string, string>;
  /** « équipe|rôle » → identifiant et intitulé. */
  roles: Map<string, { id: string; nom: string }>;
  /** Matricule et adresse → identifiant, pour les employés déjà en place. */
  employes: Map<string, string>;
  /** Identifiant → manager, pour simuler les liens avant de les écrire. */
  managers: Map<string, string | null>;
  emailsExistants: Set<string>;
  matriculesExistants: Set<string>;
}

export interface ResultatImport {
  rapport: RapportImport;
  /** Employés réellement créés. */
  crees: number;
  /** Lignes ignorées ou mises à jour au titre d'un conflit (`CA-8`). */
  conflitsTraites: number;
  /** Invitations envoyées (`CA-7`). */
  invitations: number;
  /** Employés dont le manager cité n'est pas encore dans l'entreprise. */
  managersAttendus: number;
  /** Employés déjà en place que ce fichier a rattachés à leur manager. */
  rattaches: number;
}

/** Normalise une clé de référence : insensible à la casse et aux espaces. */
function cle(valeur: string): string {
  return valeur.trim().toLowerCase();
}

function estDejaLa(ligne: LigneImport, referentiel: Referentiel): boolean {
  return (
    ligne.matricule !== null && referentiel.matriculesExistants.has(ligne.matricule.toUpperCase())
  );
}

/** Ce que le fichier contient, avant tout jugement : une ligne refusée se montre aussi. */
function ligneBrute(
  cellules: readonly string[],
  colonnes: Correspondance,
  ligne: number,
): Omit<LigneApercu, 'etat'> {
  const valeur = (champ: string): string => {
    const index = colonnes[champ];
    return index === undefined ? '' : (cellules[index] ?? '').trim();
  };
  return {
    ligne,
    matricule: valeur('matricule'),
    prenom: valeur('prenom'),
    nom: valeur('nom'),
    emailPro: valeur('emailPro'),
    poste: valeur('poste'),
    departement: valeur('departement'),
    manager: valeur('manager'),
    dateEmbauche: normaliserLaDate(valeur('dateEmbauche')),
  };
}

/**
 * Les liens manager qui ne se feront pas à l'import — **aucun ne bloque**.
 *
 * Les liens se posent un à un sur l'organisation en place, dans l'ordre de
 * l'écriture : c'est ainsi qu'une boucle avec l'existant se voit d'avance.
 */
function avertirSurLesManagers(
  lignes: readonly LigneImport[],
  referentiel: Referentiel,
): ErreurLigne[] {
  const avertissements: ErreurLigne[] = [];
  const parents = new Map(referentiel.managers);
  const parReference = new Map(referentiel.employes);
  const identifiantDe = (ligne: LigneImport): string =>
    estDejaLa(ligne, referentiel)
      ? (referentiel.employes.get(cle(ligne.matricule as string)) as string)
      : `ligne:${String(ligne.ligne)}`;

  for (const ligne of lignes) {
    const id = identifiantDe(ligne);
    if (ligne.matricule) parReference.set(cle(ligne.matricule), id);
    parReference.set(cle(ligne.emailPro), id);
  }

  for (const ligne of lignes) {
    if (ligne.manager === null) continue;
    const signaler = (regle: string): void => {
      avertissements.push({
        ligne: ligne.ligne,
        champ: 'manager',
        regle,
        valeur: ligne.manager as string,
      });
    };

    const id = identifiantDe(ligne);
    const managerId = parReference.get(cle(ligne.manager));
    if (managerId === undefined) {
      signaler(
        managerAttendable(ligne.manager)
          ? AVERTISSEMENTS_IMPORT.MANAGER_ATTENDU
          : AVERTISSEMENTS_IMPORT.MANAGER_NON_RECONNU,
      );
      continue;
    }

    // Une boucle interne au fichier est déjà une erreur (`CA-3`).
    if (referentiel.managers.has(id)) {
      const verdict = cheminDeBoucle(parents, id, managerId);
      if (verdict.chemin !== null || verdict.tronquee) {
        signaler(AVERTISSEMENTS_IMPORT.MANAGER_EN_BOUCLE);
        continue;
      }
    }
    parents.set(id, managerId);
  }
  return avertissements;
}

@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly invitations: InvitationService,
    private readonly employes: EmployesService,
  ) {}

  // -------------------------------------------------------------------------
  // Analyse — CA-1, CA-3, CA-4, CA-8
  // -------------------------------------------------------------------------

  /**
   * Lit, valide, et rend un rapport **sans rien écrire**.
   *
   * C'est l'étape que `TST-030` protège : elle doit pouvoir être rejouée
   * autant de fois qu'il le faut, et ne jamais laisser de trace.
   */
  async analyser(
    contenu: Buffer,
    correspondance?: Correspondance,
  ): Promise<{
    rapport: RapportImport;
    lignes: LigneImport[];
    entetes: string[];
    /** Toutes les lignes lues, fautives comprises. */
    apercu: LigneApercu[];
  }> {
    const fichier = lireLeFichier(contenu);

    if (fichier === null || fichier.lignes.length === 0) {
      return {
        rapport: {
          lues: 0,
          valides: 0,
          erreurs: [
            {
              ligne: 1,
              champ: '',
              regle: fichier === null ? REFUS_IMPORT.FICHIER_ILLISIBLE : REFUS_IMPORT.FICHIER_VIDE,
            },
          ],
          avertissements: [],
          conflits: [],
          referencesInconnues: [],
        },
        lignes: [],
        apercu: [],
        entetes: fichier?.entetes ?? [],
      };
    }

    const colonnes = correspondance ?? correspondanceAutomatique(fichier.entetes);
    const manquants = champsManquants(colonnes);
    if (manquants.length > 0) {
      return {
        rapport: {
          lues: fichier.lignes.length,
          valides: 0,
          erreurs: manquants.map((champ) => ({
            ligne: 1,
            champ,
            regle: REFUS_IMPORT.COLONNE_MANQUANTE,
          })),
          avertissements: [],
          conflits: [],
          referencesInconnues: [],
        },
        lignes: [],
        apercu: [],
        entetes: fichier.entetes,
      };
    }

    const referentiel = await this.referentiel();
    const erreurs: ErreurLigne[] = [];
    const lignes: LigneImport[] = [];
    const conflits = new Set<string>();
    const referencesInconnues = new Set<string>();
    /** Matricules déjà vus **dans le fichier**, pour les doublons internes. */
    const vus = new Map<string, number>();
    const emailsVus = new Map<string, number>();
    const brutes: Omit<LigneApercu, 'etat'>[] = [];

    let lues = 0;
    fichier.lignes.forEach((cellules, index) => {
      // L'utilisateur compte comme son tableur : une ligne vide compte aussi.
      const numero = fichier.numeros[index] ?? index + 2;
      const exemple = colonnes['matricule'];
      if (exemple !== undefined && cellules[exemple]?.trim().toUpperCase() === MATRICULE_EXEMPLE) {
        return;
      }
      lues += 1;
      brutes.push(ligneBrute(cellules, colonnes, numero));
      const lue = this.lireLaLigne(cellules, colonnes, numero, erreurs);
      if (!lue) return;
      this.verifierLAdresse(lue, referentiel, emailsVus, erreurs);

      if (lue.matricule === null) {
        this.verifierLesReferences(lue, referentiel, erreurs, referencesInconnues);
        lignes.push(lue);
        return;
      }

      const matricule = lue.matricule.toUpperCase();
      const precedente = vus.get(matricule);
      if (precedente !== undefined) {
        erreurs.push({
          ligne: numero,
          champ: 'matricule',
          regle: REFUS_IMPORT.DOUBLON_DANS_LE_FICHIER,
          valeur: lue.matricule,
          lignesLiees: [precedente, numero],
        });
        return;
      }
      vus.set(matricule, numero);

      if (referentiel.matriculesExistants.has(matricule)) conflits.add(lue.matricule);

      this.verifierLesReferences(lue, referentiel, erreurs, referencesInconnues);
      lignes.push(lue);
    });

    // `CA-3` — les boucles ne se voient pas ligne par ligne : trois lignes
    // valides séparément peuvent se désigner en rond.
    erreurs.push(...detecterLesBoucles(lignes));
    const avertissements = avertirSurLesManagers(lignes, referentiel);

    // Ce que l'écriture refuserait se dit ici : une vérification au vert ne
    // doit pas être démentie par l'import.
    if (!(await this.offreSuffisante(lignes, referentiel))) {
      erreurs.push({ ligne: 1, champ: '', regle: REFUS_IMPORT.OFFRE_DEPASSEE });
    }

    const enErreur = lignesEnErreur(erreurs);
    const aVerifier = new Set(avertissements.map((avertissement) => avertissement.ligne));
    for (const ligne of lignes) if (estDejaLa(ligne, referentiel)) aVerifier.add(ligne.ligne);
    return {
      rapport: {
        lues,
        valides: lignes.filter(({ ligne }) => !enErreur.has(ligne)).length,
        erreurs: [...erreurs].sort((a, b) => a.ligne - b.ligne),
        avertissements,
        conflits: [...conflits],
        referencesInconnues: [...referencesInconnues],
      },
      lignes,
      entetes: fichier.entetes,
      apercu: brutes.map((brute) => ({
        ...brute,
        etat: enErreur.has(brute.ligne)
          ? 'ERREUR'
          : aVerifier.has(brute.ligne)
            ? 'A_VERIFIER'
            : 'PRETE',
      })),
    };
  }

  /** Une ligne, validée champ par champ. `null` dès qu'elle est refusée. */
  private lireLaLigne(
    cellules: readonly string[],
    colonnes: Correspondance,
    numero: number,
    erreurs: ErreurLigne[],
  ): LigneImport | null {
    const avant = erreurs.length;
    const valeur = (champ: string): string => {
      const index = colonnes[champ];
      return index === undefined ? '' : (cellules[index] ?? '').trim();
    };

    for (const colonne of COLONNES_IMPORT) {
      if (colonne.obligatoire && valeur(colonne.champ) === '') {
        erreurs.push({ ligne: numero, champ: colonne.champ, regle: REFUS_IMPORT.VALEUR_REQUISE });
      }
    }
    if (erreurs.length > avant) return null;

    // Le **schéma du dossier**, pas un second jeu de règles : un import qui
    // accepterait ce qu'un formulaire refuse créerait deux vérités.
    const analyse = ligneImportSchema.safeParse({
      matricule: valeur('matricule') || undefined,
      prenom: valeur('prenom'),
      nom: valeur('nom'),
      emailPro: valeur('emailPro'),
      poste: valeur('poste'),
      dateEmbauche: normaliserLaDate(valeur('dateEmbauche')),
      genre: normaliserLeGenre(valeur('genre')),
      dateNaissance: normaliserLaDate(valeur('dateNaissance')) || undefined,
      regimeHeures: normaliserLeRegime(valeur('regimeHeures')),
    });

    if (!analyse.success) {
      for (const probleme of analyse.error.issues) {
        erreurs.push({
          ligne: numero,
          champ: String(probleme.path[0] ?? ''),
          regle: REFUS_IMPORT.VALEUR_INVALIDE,
          valeur: valeur(String(probleme.path[0] ?? '')),
        });
      }
      return null;
    }

    if (
      analyse.data.dateNaissance &&
      !naissanceCoherente(analyse.data.dateNaissance, analyse.data.dateEmbauche)
    ) {
      erreurs.push({
        ligne: numero,
        champ: 'dateNaissance',
        regle: REFUS_IMPORT.NAISSANCE_INCOHERENTE,
        valeur: valeur('dateNaissance'),
      });
      return null;
    }

    return {
      ligne: numero,
      ...analyse.data,
      matricule: analyse.data.matricule ?? null,
      genre: analyse.data.genre ?? null,
      dateNaissance: analyse.data.dateNaissance ?? null,
      regimeHeures: analyse.data.regimeHeures ?? null,
      equipe: valeur('equipe') || null,
      departement: valeur('departement'),
      site: valeur('site'),
      grade: valeur('grade') || null,
      manager: valeur('manager') || null,
      telephone: valeur('telephone') || null,
    };
  }

  /** `CA-4` — un département, un site ou un grade cité doit exister. */
  private verifierLesReferences(
    ligne: LigneImport,
    referentiel: Referentiel,
    erreurs: ErreurLigne[],
    inconnues: Set<string>,
  ): void {
    const verifier = (champ: string, valeur: string | null, table: Map<string, string>): void => {
      if (valeur === null || valeur === '') return;
      if (table.has(cle(valeur))) return;

      inconnues.add(`${champ}:${valeur}`);
      erreurs.push({
        ligne: ligne.ligne,
        champ,
        regle: REFUS_IMPORT.REFERENCE_INCONNUE,
        valeur,
      });
    };

    verifier('departement', ligne.departement, referentiel.departements);
    // Une équipe se cherche **dans son département** : « Support » existe
    // souvent dans deux d'entre eux.
    if (ligne.equipe !== null && !referentiel.equipes.has(cleEquipe(ligne, referentiel))) {
      inconnues.add(`equipe:${ligne.equipe}`);
      erreurs.push({
        ligne: ligne.ligne,
        champ: 'equipe',
        regle: REFUS_IMPORT.REFERENCE_INCONNUE,
        valeur: ligne.equipe,
      });
    }
    verifier('site', ligne.site, referentiel.sites);
    verifier('grade', ligne.grade, referentiel.grades);
  }

  /** Une adresse n'appartient qu'à une personne, dans le fichier comme en base. */
  private verifierLAdresse(
    ligne: LigneImport,
    referentiel: Referentiel,
    vues: Map<string, number>,
    erreurs: ErreurLigne[],
  ): void {
    const adresse = cle(ligne.emailPro);
    const precedente = vues.get(adresse);
    // Le même matricule deux fois a déjà son propre refus.
    if (precedente !== undefined) {
      erreurs.push({
        ligne: ligne.ligne,
        champ: 'emailPro',
        regle: REFUS_IMPORT.EMAIL_EN_DOUBLE,
        valeur: ligne.emailPro,
        lignesLiees: [precedente, ligne.ligne],
      });
      return;
    }
    vues.set(adresse, ligne.ligne);

    if (!estDejaLa(ligne, referentiel) && referentiel.emailsExistants.has(adresse)) {
      erreurs.push({
        ligne: ligne.ligne,
        champ: 'emailPro',
        regle: REFUS_IMPORT.EMAIL_DEJA_PRESENT,
        valeur: ligne.emailPro,
      });
    }
  }

  private async offreSuffisante(
    lignes: readonly LigneImport[],
    referentiel: Referentiel,
  ): Promise<boolean> {
    try {
      await this.employes.exigerCapacite(
        lignes.filter((ligne) => !estDejaLa(ligne, referentiel)).length,
      );
      return true;
    } catch (erreur) {
      if (erreur instanceof ApiException) return false;
      throw erreur;
    }
  }

  // -------------------------------------------------------------------------
  // Import — CA-2, CA-6, CA-7, CA-8
  // -------------------------------------------------------------------------

  /**
   * Écrit le lot **en une transaction** (`CA-2`).
   *
   * Rien n'est écrit si le rapport porte la moindre erreur : c'est `TST-030`,
   * et c'est vérifié ici et non au seul écran — l'appel direct de l'API suit
   * la même règle.
   *
   * Les managers sont résolus **après** la création de toutes les lignes :
   * une ligne peut désigner comme manager quelqu'un qui n'existe pas encore
   * au moment où on l'écrit.
   */
  async importer(
    contenu: Buffer,
    options: ImportOptions,
    nomFichier: string,
    correspondance?: Correspondance,
  ): Promise<ResultatImport> {
    const { rapport, lignes } = await this.analyser(contenu, correspondance);

    if (!importable(rapport)) {
      throw ApiException.validation(
        rapport.erreurs.map((erreur) => ({
          field: `ligne ${String(erreur.ligne)}${erreur.champ ? `.${erreur.champ}` : ''}`,
          rule: erreur.regle,
          ...(erreur.valeur === undefined ? {} : { params: { valeur: erreur.valeur } }),
        })),
      );
    }

    const referentiel = await this.referentiel();
    const tenantId = requireTenantId();

    const { crees, conflitsTraites, managersAttendus, rattaches, suites } =
      await this.prisma.db.$transaction(
        async (tx) => this.ecrire(tx, lignes, referentiel, options, tenantId),
        // 1 000 lignes doivent tenir dans le budget de `CA-6` ; la transaction
        // ne doit pas expirer avant lui.
        { timeout: 120_000, maxWait: 10_000 },
      );

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.IMPORT_EMPLOYES,
      action: AUDIT_ACTIONS.CREER,
      after: {
        fichier: nomFichier,
        // L'empreinte identifie le fichier sans le conserver : « est-ce le
        // même qu'hier ? » doit trouver une réponse.
        empreinte: createHash('sha256').update(contenu).digest('hex'),
        lues: rapport.lues,
        crees,
        conflits: conflitsTraites,
      },
    });

    await this.employes.notifierLesSuites(suites);

    // `CA-7` — **après** la transaction, et sans la faire échouer : deux cents
    // dossiers créés ne doivent pas être perdus parce qu'un serveur de
    // courriel refuse une adresse.
    const invitations = options.inviter ? await this.inviterLesImportes(lignes) : 0;

    return { rapport, crees, conflitsTraites, invitations, managersAttendus, rattaches };
  }

  /** L'écriture proprement dite, dans la transaction de l'appelant. */
  private async ecrire(
    transaction: ClientTransactionDossier,
    lignes: readonly LigneImport[],
    referentiel: Referentiel,
    options: ImportOptions,
    tenantId: string,
  ): Promise<{
    crees: number;
    conflitsTraites: number;
    managersAttendus: number;
    rattaches: number;
    suites: readonly SuiteDeDossier[];
  }> {
    const tx = transaction as ClientImport;
    const existe = (ligne: LigneImport): boolean => estDejaLa(ligne, referentiel);
    const aEcrire = lignes.filter((ligne) => !existe(ligne));
    const enConflit = lignes.length - aEcrire.length;

    if (options.surConflit === 'METTRE_A_JOUR') {
      for (const ligne of lignes) {
        if (!existe(ligne)) continue;
        await tx.employee.updateMany({
          where: { employeeNumber: ligne.matricule as string },
          data: {
            firstName: ligne.prenom,
            lastName: ligne.nom,
            ...affectation(ligne, referentiel),
            ...etatCivil(ligne),
            siteId: referentiel.sites.get(cle(ligne.site)) as string,
            ...(ligne.grade ? { gradeId: referentiel.grades.get(cle(ligne.grade)) ?? null } : {}),
            ...(ligne.telephone ? { phone: ligne.telephone } : {}),
          },
        });
      }
    }

    if (aEcrire.length > 0) {
      const matricules = await this.attribuerLesMatricules(tx, aEcrire);
      await tx.employee.createMany({
        data: aEcrire.map((ligne, index) => ({
          tenantId,
          employeeNumber: matricules[index] as string,
          firstName: ligne.prenom,
          lastName: ligne.nom,
          workEmail: ligne.emailPro,
          ...affectation(ligne, referentiel),
          ...etatCivil(ligne),
          siteId: referentiel.sites.get(cle(ligne.site)) as string,
          gradeId: ligne.grade ? (referentiel.grades.get(cle(ligne.grade)) ?? null) : null,
          status: STATUT_INITIAL as never,
          hireDate: new Date(`${ligne.dateEmbauche}T00:00:00.000Z`),
          ...(ligne.telephone ? { phone: ligne.telephone } : {}),
        })),
      });
    }

    // Une ligne ignorée l'est entièrement, manager compris.
    const ecrites = options.surConflit === 'METTRE_A_JOUR' ? lignes : aEcrire;
    const managersAttendus = await this.resoudreLesManagers(
      transaction,
      ecrites,
      referentiel,
      ecrites.length > aEcrire.length,
      tenantId,
    );

    const arrivants = await tx.employee.findMany({
      where: { workEmail: { in: aEcrire.map((ligne) => ligne.emailPro) } },
      select: { id: true, firstName: true, lastName: true, workEmail: true },
    });
    const matriculeSaisi = new Map(aEcrire.map((ligne) => [ligne.emailPro, ligne.matricule]));
    const { rattaches, suites } = await this.employes.rattacherEnAttente(
      transaction,
      arrivants.map((arrivant) => {
        // Seul un matricule **écrit dans le fichier** identifie quelqu'un ;
        // celui de la série vient d'être attribué au premier venu.
        const matricule = matriculeSaisi.get(arrivant.workEmail) ?? null;
        return {
          id: arrivant.id,
          nom: `${arrivant.firstName} ${arrivant.lastName}`,
          references: matricule === null ? [arrivant.workEmail] : [arrivant.workEmail, matricule],
        };
      }),
    );

    return {
      crees: aEcrire.length,
      conflitsTraites: enConflit,
      managersAttendus,
      rattaches,
      suites,
    };
  }

  /**
   * Deuxième passe : le lien manager, une fois tout le monde écrit.
   *
   * Les boucles du lot ont déjà été refusées (`CA-3`). Une boucle **avec
   * l'existant** ne peut naître que d'une fiche mise à jour : le lien est
   * alors laissé tel quel, comme la vérification l'a annoncé.
   *
   * Un manager qui n'est pas encore dans l'entreprise ne bloque personne : sa
   * référence attend. Rend le nombre de liens en attente.
   */
  private async resoudreLesManagers(
    transaction: ClientTransactionDossier,
    lignes: readonly LigneImport[],
    referentiel: Referentiel,
    fichesMisesAJour: boolean,
    tenantId: string,
  ): Promise<number> {
    const tx = transaction as ClientImport;
    const sql = transaction as unknown as ClientSql;
    const avecManager = lignes.filter((ligne) => ligne.manager !== null);
    if (avecManager.length === 0) return 0;

    // Par l'adresse professionnelle, unique elle aussi : le matricule d'une
    // ligne peut venir d'être attribué.
    const emails = lignes.map((ligne) => ligne.emailPro);
    const ecrits = await tx.employee.findMany({
      where: { workEmail: { in: emails } },
      select: { id: true, employeeNumber: true, workEmail: true },
    });

    const parReference = new Map<string, string>(referentiel.employes);
    for (const employe of ecrits) {
      parReference.set(cle(employe.employeeNumber), employe.id);
      parReference.set(cle(employe.workEmail), employe.id);
    }

    if (fichesMisesAJour) await verrouillerLaHierarchie(sql, tenantId);

    let attendus = 0;
    for (const ligne of avecManager) {
      const reference = cle(ligne.manager as string);
      const employeId = parReference.get(cle(ligne.matricule ?? ligne.emailPro));
      const managerId = parReference.get(reference);
      if (!employeId || employeId === managerId) continue;

      if (!managerId) {
        if (!managerAttendable(reference)) continue;
        // `managerId: null` — une fiche mise à jour garde le manager qu'elle a.
        const { count } = await tx.employee.updateMany({
          where: { id: employeId, managerId: null },
          data: { pendingManagerRef: reference },
        });
        attendus += count;
        continue;
      }

      if (fichesMisesAJour) {
        const verdict = await verifierBoucleManager(sql, tenantId, employeId, managerId);
        if (verdict.chemin !== null || verdict.tronquee) continue;
      }

      await tx.employee.update({ where: { id: employeId }, data: { managerId } });
    }
    return attendus;
  }

  /**
   * Un matricule par ligne qui n'en porte pas, à la suite de la série — et
   * de ce que le fichier apporte lui-même dans cette série.
   */
  private async attribuerLesMatricules(
    tx: ClientImport,
    lignes: readonly LigneImport[],
  ): Promise<string[]> {
    const poses = lignes.map((ligne) => ligne.matricule);
    if (!poses.includes(null)) return poses as string[];

    const pris = poses.filter((matricule) => matricule !== null);
    await attribuerCode(tx, 'EMPLOYE', async (prefixe) => {
      pris.push(...(await this.employes.matricules(tx, prefixe)));
      return pris;
    });
    return poses.map((matricule) => {
      if (matricule !== null) return matricule;
      const suivant = prochainCode(PREFIXES_CODE.EMPLOYE, pris);
      pris.push(suivant);
      return suivant;
    });
  }

  /** `CA-7` — invitations en lot, sans bloquer l'import. */
  private async inviterLesImportes(lignes: readonly LigneImport[]): Promise<number> {
    const rapport = await this.invitations.inviter(
      // Aucun rôle explicite : le rôle Employé est implicite (`HRP-016`), et
      // attribuer autre chose à l'import donnerait des droits que personne n'a
      // demandés.
      lignes.map((ligne) => ({ email: ligne.emailPro, roles: [] })),
      contexteAuditCourant().actorUserId ?? null,
    );
    return rapport.envoyees.length;
  }

  // -------------------------------------------------------------------------
  // Référentiel
  // -------------------------------------------------------------------------

  /**
   * Charge en une fois ce que les lignes vont citer.
   *
   * Une requête par ligne mettrait mille allers-retours sur un fichier de
   * mille lignes, et `CA-6` ne tiendrait pas. Chaque entité est indexée par
   * son **code et son nom** : un tableur contient l'un ou l'autre, rarement
   * les deux, et jamais l'identifiant interne.
   */
  private async referentiel(): Promise<Referentiel> {
    const [equipes, roles, departements, sites, grades, employes] = await Promise.all([
      this.prisma.db.team.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, code: true, name: true, departmentId: true },
      }),
      this.prisma.db.jobRole.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, name: true, teamId: true },
      }),
      this.prisma.db.department.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, code: true, name: true },
      }),
      this.prisma.db.site.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, code: true, name: true },
      }),
      this.prisma.db.grade.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, code: true, name: true },
      }),
      // Hors portée : l'unicité et les managers se jugent sur l'entreprise, pas
      // sur le site de qui importe.
      runWithoutAuthzScope(async () =>
        this.prisma.db.employee.findMany({
          select: { id: true, employeeNumber: true, workEmail: true, managerId: true },
        }),
      ),
    ]);

    const indexer = (
      entites: readonly { id: string; code: string; name: string }[],
    ): Map<string, string> => {
      const table = new Map<string, string>();
      for (const entite of entites) {
        table.set(cle(entite.code), entite.id);
        table.set(cle(entite.name), entite.id);
      }
      return table;
    };

    const parEmploye = new Map<string, string>();
    const matricules = new Set<string>();
    for (const employe of employes) {
      parEmploye.set(cle(employe.employeeNumber), employe.id);
      parEmploye.set(cle(employe.workEmail), employe.id);
      matricules.add(employe.employeeNumber.toUpperCase());
    }

    return {
      departements: indexer(departements),
      sites: indexer(sites),
      grades: indexer(grades),
      equipes: new Map(
        equipes.flatMap((equipe) => [
          [`${equipe.departmentId}|${cleLibelle(equipe.name)}`, equipe.id] as const,
          [`${equipe.departmentId}|${cleLibelle(equipe.code)}`, equipe.id] as const,
        ]),
      ),
      roles: new Map(
        roles.map((role) => [
          `${role.teamId}|${cleLibelle(role.name)}`,
          { id: role.id, nom: role.name },
        ]),
      ),
      employes: parEmploye,
      managers: new Map(employes.map((employe) => [employe.id, employe.managerId])),
      emailsExistants: new Set(employes.map((employe) => cle(employe.workEmail))),
      matriculesExistants: matricules,
    };
  }
}

/**
 * Ramène les formats de date usuels d'un tableur à la date civile.
 *
 * `31/03/2026` et `31-03-2026` sont ce qu'un tableur francophone écrit ; le
 * schéma, lui, n'accepte que `2026-03-31`. Convertir ici plutôt qu'assouplir
 * le schéma : c'est l'import qui parle au tableur, pas le dossier.
 */
/** Excel ou CSV, reconnu à ses octets et non à son nom. `null` : illisible. */
function lireLeFichier(
  contenu: Buffer,
): Pick<FichierAnalyse, 'entetes' | 'lignes' | 'numeros'> | null {
  if (estUnClasseurAncien(contenu)) return null;
  if (!estUneArchive(contenu)) return analyserCsv(decoder(contenu, detecterLEncodage(contenu)));

  const feuille = lireXlsx(contenu);
  if (feuille === null) return null;
  const [entete, ...donnees] = feuille;
  return {
    entetes: entete?.cellules ?? [],
    lignes: donnees.map(({ cellules }) => cellules),
    numeros: donnees.map(({ numero }) => numero),
  };
}

function normaliserLaDate(valeur: string): string {
  const francais = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(valeur.trim());
  if (francais) return `${francais[3] as string}-${francais[2] as string}-${francais[1] as string}`;
  return valeur.trim();
}

function cleEquipe(ligne: LigneImport, referentiel: Referentiel): string {
  const departement = referentiel.departements.get(cle(ligne.departement)) ?? '';
  return `${departement}|${cleLibelle(ligne.equipe ?? '')}`;
}

/**
 * Département, équipe, rôle et poste d'une ligne. Le poste devient un rôle
 * quand l'équipe en porte un du même nom ; sinon il reste un intitulé libre.
 */
function affectation(
  ligne: LigneImport,
  referentiel: Referentiel,
): { jobTitle: string; departmentId: string; teamId: string | null; jobRoleId: string | null } {
  const equipe = referentiel.equipes.get(cleEquipe(ligne, referentiel)) ?? null;
  const role = equipe ? referentiel.roles.get(`${equipe}|${cleLibelle(ligne.poste)}`) : undefined;
  return {
    jobTitle: role?.nom ?? ligne.poste,
    departmentId: referentiel.departements.get(cle(ligne.departement)) as string,
    teamId: equipe,
    jobRoleId: role?.id ?? null,
  };
}

function etatCivil(ligne: LigneImport): {
  gender?: Genre;
  birthDate?: Date;
  weeklyHours?: number;
  workPattern?: number[];
} {
  return {
    ...(ligne.genre ? { gender: ligne.genre } : {}),
    ...(ligne.dateNaissance ? { birthDate: new Date(`${ligne.dateNaissance}T00:00:00.000Z`) } : {}),
    ...(ligne.regimeHeures
      ? {
          weeklyHours: ligne.regimeHeures,
          workPattern: [...rythmePourRegime(ligne.regimeHeures)],
        }
      : {}),
  };
}

/** « F », « Femme », « M », « Homme »… Toute autre valeur part au schéma, qui la refuse. */
function normaliserLeGenre(valeur: string): string | undefined {
  const cleGenre = cleLibelle(valeur);
  if (cleGenre === '') return undefined;
  if (['f', 'femme', 'female', 'mme', 'feminin'].includes(cleGenre)) return 'FEMALE';
  if (['m', 'h', 'homme', 'male', 'masculin'].includes(cleGenre)) return 'MALE';
  return valeur;
}

/** « 40 », « 40h », « 40 heures ». */
function normaliserLeRegime(valeur: string): number | string | undefined {
  if (valeur === '') return undefined;
  const nombre = /^(\d{2})\s*(h|heures?)?$/i.exec(valeur);
  return nombre ? Number(nombre[1]) : valeur;
}
