import { Injectable } from '@nestjs/common';
import {
  VERSION_EXPORT,
  motifFermeture,
  nomFichierExportPersonnel,
  type AbsenceExportee,
  type AccesExportes,
  type CritereExporte,
  type DocumentExporte,
  type EvaluationExportee,
  type ExportPersonnel,
  type InformationsExportees,
  type MouvementExporte,
  type ResumeExportPersonnel,
  type StatutEvaluation,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { FichiersService } from '../fichiers/fichiers.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Export des données personnelles d'une personne (`HRP-099`, `CA-2`, `CA-8`).
 *
 * Cinq décisions portent ce service.
 *
 * **`CA-8` est tenu par la forme du contrat, pas par ce service.** Les types
 * de `export-personnel.ts` n'ont **aucun champ** où le nom d'un tiers
 * entrerait — ni valideur, ni évaluateur, ni déposant, ni manager. Les
 * projections ci-dessous ne peuvent donc pas en rendre un, même en le lisant
 * (`HRP-072`, `HRP-090`, même technique) ; et les `select` ne le demandent
 * pas non plus, ce qui ferme la question une seconde fois pour qui lirait les
 * journaux de requêtes.
 *
 * **L'export ne peut pas être plus ouvert que l'écran** (`HRP-041`,
 * `HRP-073`, même règle) : une évaluation n'y entre que si `RG-EVA-08` la
 * rend lisible de l'évalué, et c'est `motifFermeture` — la **même** fonction
 * que `HRP-090` — qui le décide. Un second jugement écrit ici aurait fini par
 * publier par fichier ce que l'écran refuse.
 *
 * **Le périmètre vient de la demande enregistrée**, jamais d'un identifiant
 * du client : c'est elle qui nomme le dossier, et c'est aussi ce qui fait que
 * `CA-2` et `CA-6` ne peuvent pas diverger — il n'existe pas d'export sans
 * ligne au registre.
 *
 * **Le fichier passe par le stockage chiffré** (`HRP-044`) et se récupère par
 * un lien signé à durée limitée, comme tout document : un corps de réponse
 * aurait fait transiter le dossier complet dans un journal de serveur mandataire,
 * et n'aurait rien laissé à retélécharger.
 *
 * **La trace est écrite dans la même transaction logique que la remise** : un
 * export sans trace n'est pas un export (`HRP-042`, même engagement), et le
 * journal porte le compte de ce qui est sorti, section par section.
 */

/** Le lot de lignes lu par requête. Borne la mémoire d'un export. */
const PLAFOND_LIGNES = 5_000;

@Injectable()
export class ExportPersonnelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fichiers: FichiersService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Produit le fichier et le range. Rend de quoi le télécharger.
   *
   * L'ordre : composer, écrire, consigner. Consigner avant d'écrire aurait
   * laissé au registre la trace d'un fichier que personne n'a reçu.
   */
  async produire(employeId: string, demandeId: string): Promise<ResumeExportPersonnel> {
    const contenu = await this.composer(employeId);
    const jour = contenu.genereLe.slice(0, 10);
    const nomFichier = nomFichierExportPersonnel(contenu.informations.matricule, jour);

    const fichier = await this.fichiers.deposer({
      domaine: 'export_personnel',
      nomOrigine: nomFichier,
      contenu: Buffer.from(JSON.stringify(contenu, null, 2), 'utf8'),
    });

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.EMPLOYE,
      resourceId: employeId,
      action: AUDIT_ACTIONS.EXPORT_PERSONNEL,
      // Le compte de ce qui est sorti, jamais son contenu : « ce fichier
      // contenait-il ses évaluations ? » doit trouver une réponse sans que le
      // journal devienne une seconde copie du dossier (`HRP-042`).
      after: {
        demandeId,
        fichierId: fichier.id,
        nomFichier,
        version: VERSION_EXPORT,
        absences: contenu.conges.absences.length,
        mouvements: contenu.conges.mouvementsDeSolde.length,
        evaluations: contenu.evaluations.length,
        documents: contenu.documents.length,
      },
      reason: 'demande d’accès aux données personnelles',
    });

    return {
      fichierId: fichier.id,
      nomFichier,
      tailleOctets: fichier.taille,
      genereLe: contenu.genereLe,
      demandeId,
    };
  }

  // -------------------------------------------------------------------------
  // La composition — CA-8
  // -------------------------------------------------------------------------

  /** Le contenu du fichier, section par section. Aucune écriture. */
  async composer(employeId: string): Promise<ExportPersonnel> {
    const dossier = await this.prisma.db.employee.findUnique({
      where: { id: employeId },
      select: {
        id: true,
        tenantId: true,
        employeeNumber: true,
        firstName: true,
        lastName: true,
        workEmail: true,
        jobTitle: true,
        status: true,
        hireDate: true,
        departureDate: true,
        workPattern: true,
        phone: true,
        personalPhone: true,
        personalEmail: true,
        address: true,
        postalCode: true,
        city: true,
        country: true,
        emergencyContactName: true,
        emergencyContactRelation: true,
        emergencyContactPhone: true,
        customFields: true,
        userId: true,
        gender: true,
        birthDate: true,
        weeklyHours: true,
        team: { select: { name: true } },
        department: { select: { name: true } },
        site: { select: { name: true } },
        grade: { select: { name: true } },
      },
    });

    if (dossier === null) throw ApiException.notFound('employe');

    const entreprise = await runWithoutAuthzScope(async () =>
      this.prisma.db.tenant.findUnique({
        where: { id: dossier.tenantId },
        select: { name: true },
      }),
    );

    const [conges, evaluations, documents, acces] = await Promise.all([
      this.conges(employeId),
      this.evaluations(employeId),
      this.documents(employeId),
      this.acces(dossier.userId),
    ]);

    return {
      genereLe: new Date().toISOString(),
      entreprise: entreprise?.name ?? '',
      employeId: dossier.id,
      informations: informations(dossier),
      conges,
      evaluations,
      documents,
      acces,
    };
  }

  /** Ses absences et ses mouvements de solde. **Aucun valideur.** */
  private async conges(employeId: string): Promise<ExportPersonnel['conges']> {
    const [demandes, mouvements] = await Promise.all([
      this.prisma.db.leaveRequest.findMany({
        where: { employeeId: employeId },
        orderBy: [{ startDate: 'desc' }],
        take: PLAFOND_LIGNES,
        select: {
          startDate: true,
          endDate: true,
          halfDays: true,
          durationMinutes: true,
          status: true,
          reason: true,
          createdAt: true,
          decidedAt: true,
          leaveType: { select: { name: true } },
        },
      }),
      this.prisma.db.leaveBalanceMovement.findMany({
        where: { employeeId: employeId },
        orderBy: [{ effectiveOn: 'desc' }],
        take: PLAFOND_LIGNES,
        select: {
          nature: true,
          quantityHalfDays: true,
          effectiveOn: true,
          motif: true,
          leaveType: { select: { name: true } },
        },
      }),
    ]);

    const absences: AbsenceExportee[] = demandes.map((demande) => ({
      type: demande.leaveType.name,
      debut: jour(demande.startDate),
      fin: jour(demande.endDate),
      demiJournees: demande.halfDays,
      dureeMinutes: demande.durationMinutes,
      statut: demande.status,
      demandeeLe: demande.createdAt.toISOString(),
      decideeLe: demande.decidedAt?.toISOString() ?? null,
      motif: demande.reason,
    }));

    const mouvementsDeSolde: MouvementExporte[] = mouvements.map((mouvement) => ({
      type: mouvement.leaveType.name,
      nature: mouvement.nature,
      demiJournees: mouvement.quantityHalfDays,
      dateEffet: jour(mouvement.effectiveOn),
      motif: mouvement.motif,
    }));

    return { absences, mouvementsDeSolde };
  }

  /**
   * Ses évaluations **publiables**, et elles seules (`RG-EVA-08`).
   *
   * Le filtre est `motifFermeture`, la fonction même de `HRP-090` : un `where`
   * écrit à la main ici aurait été la seconde définition de « ce que l'évalué
   * peut lire », et c'est celle qui aurait fini par publier davantage.
   */
  private async evaluations(employeId: string): Promise<readonly EvaluationExportee[]> {
    const lignes = await this.prisma.db.evaluation.findMany({
      where: { employeeId: employeId },
      orderBy: [{ createdAt: 'desc' }],
      take: PLAFOND_LIGNES,
      select: {
        status: true,
        scoreHundredths: true,
        strengths: true,
        improvements: true,
        finalizedAt: true,
        campaign: {
          select: {
            name: true,
            periodStart: true,
            periodEnd: true,
            resultsVisibleToEmployee: true,
          },
        },
        template: { select: { scaleMax: true } },
        answers: {
          orderBy: [{ criterion: { position: 'asc' } }],
          select: {
            ratingHalfPoints: true,
            comment: true,
            notApplicable: true,
            criterion: { select: { label: true, weight: true } },
          },
        },
        employeeComments: {
          orderBy: [{ createdAt: 'desc' }],
          take: 1,
          select: { content: true },
        },
      },
    });

    return lignes
      .filter(
        (ligne) =>
          motifFermeture(
            ligne.status as StatutEvaluation,
            ligne.campaign.resultsVisibleToEmployee,
          ) === null,
      )
      .map((ligne): EvaluationExportee => {
        const criteres: CritereExporte[] = ligne.answers
          .filter((reponse) => !reponse.notApplicable)
          .map((reponse) => ({
            libelle: reponse.criterion.label,
            // En points et non en demi-points : le fichier se lit à l'œil nu.
            note: reponse.ratingHalfPoints === null ? null : reponse.ratingHalfPoints / 2,
            noteMax: ligne.template.scaleMax,
            ponderationCentiemes: reponse.criterion.weight,
            commentaire: reponse.comment,
          }));

        return {
          campagne: ligne.campaign.name,
          periode: `${jour(ligne.campaign.periodStart)} — ${jour(ligne.campaign.periodEnd)}`,
          statut: ligne.status,
          scoreCentiemes: ligne.scoreHundredths,
          noteMax: ligne.template.scaleMax,
          criteres,
          pointsForts: ligne.strengths,
          axesProgres: ligne.improvements,
          sonCommentaire: ligne.employeeComments[0]?.content ?? null,
          finaliseeLe: ligne.finalizedAt?.toISOString() ?? null,
        };
      });
  }

  /**
   * Ses documents, **désignés et non joints**.
   *
   * Tous ceux de son dossier, y compris ceux que la fiche ne lui montre
   * pas : une demande d'accès porte sur les données détenues, et masquer au
   * titulaire ce qu'on détient sur lui est précisément ce qu'elle vient
   * lever. Le **contenu**, lui, reste derrière le lien signé de `HRP-044`,
   * dont le contrôle est la relation au dossier (`HRP-045`).
   */
  private async documents(employeId: string): Promise<readonly DocumentExporte[]> {
    const lignes = await this.prisma.db.employeeDocument.findMany({
      where: { employeeId: employeId },
      orderBy: [{ createdAt: 'desc' }],
      take: PLAFOND_LIGNES,
      select: {
        id: true,
        title: true,
        category: true,
        createdAt: true,
        expiresOn: true,
      },
    });

    return lignes.map((ligne) => ({
      documentId: ligne.id,
      titre: ligne.title,
      categorie: ligne.category,
      deposeLe: ligne.createdAt.toISOString(),
      expireLe: ligne.expiresOn === null ? null : jour(ligne.expiresOn),
    }));
  }

  /**
   * Le compte applicatif et **ses** accès à elle.
   *
   * Ce qui n'y est pas : les consultations de son dossier par les RH. Elles
   * nomment des tiers, c'est-à-dire exactement ce que `CA-8` exclut, et elles
   * vivent au journal d'audit, qui a son écran et sa permission (`HRP-027`).
   */
  private async acces(userId: string | null): Promise<AccesExportes> {
    if (userId === null) {
      return {
        adresseDeConnexion: null,
        statutDuCompte: null,
        doubleAuthentification: false,
        roles: [],
        derniereConnexion: null,
        connexions: 0,
      };
    }

    // Hors portée : `User`, `Session` et `RoleAssignment` ne sont pas des
    // modèles portés (`SCOPED_MODELS`), et l'isolation par entreprise, elle,
    // n'est jamais levée — c'est elle qui compte ici.
    const compte = await runWithoutAuthzScope(async () =>
      this.prisma.db.user.findUnique({
        where: { id: userId },
        select: {
          email: true,
          status: true,
          mfaEnabledAt: true,
          lastLoginAt: true,
          roleAssignments: { select: { role: { select: { label: true } } } },
          _count: { select: { sessions: true } },
        },
      }),
    );

    if (compte === null) {
      return {
        adresseDeConnexion: null,
        statutDuCompte: null,
        doubleAuthentification: false,
        roles: [],
        derniereConnexion: null,
        connexions: 0,
      };
    }

    return {
      adresseDeConnexion: compte.email,
      statutDuCompte: compte.status,
      doubleAuthentification: compte.mfaEnabledAt !== null,
      roles: compte.roleAssignments.map((attribution) => attribution.role.label),
      derniereConnexion: compte.lastLoginAt?.toISOString() ?? null,
      connexions: compte._count.sessions,
    };
  }
}

/** Le dossier, projeté. Les rattachements sont des **libellés** (`HRP-043`). */
function informations(dossier: {
  employeeNumber: string;
  firstName: string;
  lastName: string;
  workEmail: string;
  jobTitle: string;
  status: string;
  hireDate: Date;
  departureDate: Date | null;
  workPattern: number[];
  phone: string | null;
  personalPhone: string | null;
  personalEmail: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
  emergencyContactName: string | null;
  emergencyContactRelation: string | null;
  emergencyContactPhone: string | null;
  customFields: unknown;
  department: { name: string };
  site: { name: string };
  grade: { name: string } | null;
  team: { name: string } | null;
  gender: string | null;
  birthDate: Date | null;
  weeklyHours: number | null;
}): InformationsExportees {
  return {
    matricule: dossier.employeeNumber,
    prenom: dossier.firstName,
    nom: dossier.lastName,
    adresseProfessionnelle: dossier.workEmail,
    poste: dossier.jobTitle,
    departement: dossier.department.name,
    equipe: dossier.team?.name ?? null,
    genre: dossier.gender,
    dateNaissance: dossier.birthDate === null ? null : jour(dossier.birthDate),
    regimeHeures: dossier.weeklyHours,
    site: dossier.site.name,
    grade: dossier.grade?.name ?? null,
    statut: dossier.status,
    dateEmbauche: jour(dossier.hireDate),
    dateDepart: dossier.departureDate === null ? null : jour(dossier.departureDate),
    rythmeTravail: dossier.workPattern,
    telephoneProfessionnel: dossier.phone,
    telephonePersonnel: dossier.personalPhone,
    courrielPersonnel: dossier.personalEmail,
    adressePersonnelle: dossier.address,
    codePostal: dossier.postalCode,
    ville: dossier.city,
    pays: dossier.country,
    contactUrgenceNom: dossier.emergencyContactName,
    contactUrgenceLien: dossier.emergencyContactRelation,
    contactUrgenceTelephone: dossier.emergencyContactPhone,
    champsPersonnalises: (dossier.customFields as Record<string, unknown>) ?? {},
  };
}

/** Une date civile reste un jour : la mettre en ISO complet la décalerait. */
function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}
