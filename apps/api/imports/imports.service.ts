import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  COLONNES_IMPORT,
  REFUS_IMPORT,
  STATUT_INITIAL,
  analyserCsv,
  champsManquants,
  correspondanceAutomatique,
  decoder,
  detecterLEncodage,
  detecterLesBoucles,
  importable,
  ligneImportSchema,
  type Correspondance,
  type ErreurLigne,
  type ImportOptions,
  type LigneImport,
  type RapportImport,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { contexteAuditCourant } from '../common/audit/audit-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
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
  /** Matricule et adresse → identifiant, pour les employés déjà en place. */
  employes: Map<string, string>;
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
}

/** Normalise une clé de référence : insensible à la casse et aux espaces. */
function cle(valeur: string): string {
  return valeur.trim().toLowerCase();
}

@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly invitations: InvitationService,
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
  ): Promise<{ rapport: RapportImport; lignes: LigneImport[]; entetes: string[] }> {
    const texte = decoder(contenu, detecterLEncodage(contenu));
    const fichier = analyserCsv(texte);

    if (fichier.lignes.length === 0) {
      return {
        rapport: {
          lues: 0,
          valides: 0,
          erreurs: [{ ligne: 1, champ: '', regle: REFUS_IMPORT.FICHIER_VIDE }],
          conflits: [],
          referencesInconnues: [],
        },
        lignes: [],
        entetes: fichier.entetes,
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
          conflits: [],
          referencesInconnues: [],
        },
        lignes: [],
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

    fichier.lignes.forEach((cellules, index) => {
      // L'en-tête est la ligne 1 : la première donnée est la 2. L'utilisateur
      // compte comme son tableur, pas comme un tableau.
      const numero = index + 2;
      const lue = this.lireLaLigne(cellules, colonnes, numero, erreurs);
      if (!lue) return;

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
    this.verifierLesManagers(lignes, referentiel, erreurs);

    return {
      rapport: {
        lues: fichier.lignes.length,
        valides: lignes.length,
        erreurs: [...erreurs].sort((a, b) => a.ligne - b.ligne),
        conflits: [...conflits],
        referencesInconnues: [...referencesInconnues],
      },
      lignes,
      entetes: fichier.entetes,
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
      matricule: valeur('matricule'),
      prenom: valeur('prenom'),
      nom: valeur('nom'),
      emailPro: valeur('emailPro'),
      poste: valeur('poste'),
      dateEmbauche: normaliserLaDate(valeur('dateEmbauche')),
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

    return {
      ligne: numero,
      ...analyse.data,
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
    verifier('site', ligne.site, referentiel.sites);
    verifier('grade', ligne.grade, referentiel.grades);
  }

  /** Un manager cité doit être dans le fichier ou déjà dans l'entreprise. */
  private verifierLesManagers(
    lignes: readonly LigneImport[],
    referentiel: Referentiel,
    erreurs: ErreurLigne[],
  ): void {
    const dansLeFichier = new Set<string>();
    for (const ligne of lignes) {
      dansLeFichier.add(cle(ligne.matricule));
      dansLeFichier.add(cle(ligne.emailPro));
    }

    for (const ligne of lignes) {
      if (ligne.manager === null) continue;
      const reference = cle(ligne.manager);
      if (dansLeFichier.has(reference) || referentiel.employes.has(reference)) continue;

      erreurs.push({
        ligne: ligne.ligne,
        champ: 'manager',
        regle: REFUS_IMPORT.MANAGER_INTROUVABLE,
        valeur: ligne.manager,
      });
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

    const { crees, conflitsTraites } = await this.prisma.db.$transaction(
      async (tx) => this.ecrire(tx as ClientImport, lignes, referentiel, options, tenantId),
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

    // `CA-7` — **après** la transaction, et sans la faire échouer : deux cents
    // dossiers créés ne doivent pas être perdus parce qu'un serveur de
    // courriel refuse une adresse.
    const invitations = options.inviter ? await this.inviterLesImportes(lignes) : 0;

    return { rapport, crees, conflitsTraites, invitations };
  }

  /** L'écriture proprement dite, dans la transaction de l'appelant. */
  private async ecrire(
    tx: ClientImport,
    lignes: readonly LigneImport[],
    referentiel: Referentiel,
    options: ImportOptions,
    tenantId: string,
  ): Promise<{ crees: number; conflitsTraites: number }> {
    const aEcrire = lignes.filter(
      (ligne) => !referentiel.matriculesExistants.has(ligne.matricule.toUpperCase()),
    );
    const enConflit = lignes.length - aEcrire.length;

    if (options.surConflit === 'METTRE_A_JOUR') {
      for (const ligne of lignes) {
        if (!referentiel.matriculesExistants.has(ligne.matricule.toUpperCase())) continue;
        await tx.employee.updateMany({
          where: { employeeNumber: ligne.matricule },
          data: {
            firstName: ligne.prenom,
            lastName: ligne.nom,
            jobTitle: ligne.poste,
            departmentId: referentiel.departements.get(cle(ligne.departement)) as string,
            siteId: referentiel.sites.get(cle(ligne.site)) as string,
            ...(ligne.grade ? { gradeId: referentiel.grades.get(cle(ligne.grade)) ?? null } : {}),
            ...(ligne.telephone ? { phone: ligne.telephone } : {}),
          },
        });
      }
    }

    if (aEcrire.length > 0) {
      await tx.employee.createMany({
        data: aEcrire.map((ligne) => ({
          tenantId,
          employeeNumber: ligne.matricule,
          firstName: ligne.prenom,
          lastName: ligne.nom,
          workEmail: ligne.emailPro,
          jobTitle: ligne.poste,
          departmentId: referentiel.departements.get(cle(ligne.departement)) as string,
          siteId: referentiel.sites.get(cle(ligne.site)) as string,
          gradeId: ligne.grade ? (referentiel.grades.get(cle(ligne.grade)) ?? null) : null,
          status: STATUT_INITIAL as never,
          hireDate: new Date(`${ligne.dateEmbauche}T00:00:00.000Z`),
          ...(ligne.telephone ? { phone: ligne.telephone } : {}),
        })),
      });
    }

    await this.resoudreLesManagers(tx, lignes, referentiel);

    return { crees: aEcrire.length, conflitsTraites: enConflit };
  }

  /**
   * Deuxième passe : le lien manager, une fois tout le monde écrit.
   *
   * Les boucles ont déjà été refusées sur le lot (`CA-3`) ; ce qui reste à
   * vérifier est la boucle **avec l'existant**, que la contrainte et le
   * contrôle de `HRP-037` prennent en charge ligne par ligne. Ici, on relit
   * les identifiants réels et on pose la colonne.
   */
  private async resoudreLesManagers(
    tx: ClientImport,
    lignes: readonly LigneImport[],
    referentiel: Referentiel,
  ): Promise<void> {
    const avecManager = lignes.filter((ligne) => ligne.manager !== null);
    if (avecManager.length === 0) return;

    const matricules = lignes.map((ligne) => ligne.matricule);
    const ecrits = await tx.employee.findMany({
      where: { employeeNumber: { in: matricules } },
      select: { id: true, employeeNumber: true, workEmail: true },
    });

    const parReference = new Map<string, string>(referentiel.employes);
    for (const employe of ecrits) {
      parReference.set(cle(employe.employeeNumber), employe.id);
      parReference.set(cle(employe.workEmail), employe.id);
    }

    for (const ligne of avecManager) {
      const employeId = parReference.get(cle(ligne.matricule));
      const managerId = parReference.get(cle(ligne.manager as string));
      if (!employeId || !managerId || employeId === managerId) continue;

      await tx.employee.update({ where: { id: employeId }, data: { managerId } });
    }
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
    const [departements, sites, grades, employes] = await Promise.all([
      this.prisma.db.department.findMany({ select: { id: true, code: true, name: true } }),
      this.prisma.db.site.findMany({ select: { id: true, code: true, name: true } }),
      this.prisma.db.grade.findMany({ select: { id: true, code: true, name: true } }),
      this.prisma.db.employee.findMany({
        select: { id: true, employeeNumber: true, workEmail: true },
      }),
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
      employes: parEmploye,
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
function normaliserLaDate(valeur: string): string {
  const francais = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(valeur.trim());
  if (francais) return `${francais[3] as string}-${francais[2] as string}-${francais[1] as string}`;
  return valeur.trim();
}
