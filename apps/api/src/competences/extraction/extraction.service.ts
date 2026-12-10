import {
  CONFIANCE_INCERTAINE,
  PROPOSITION_DUREE_JOURS,
  minimiserTexte,
  motifNonAnalysable,
  rapprochementRetenu,
  type ActivationExtractionInput,
  type AnalyseSurMonDocument,
  type CandidatRapprochement,
  type CategorieEffacement,
  type DeciderPropositionInput,
  type ExtractionCompetences,
  type ExtractionsDuDossier,
  type MotifEchecExtraction,
  type PolitiqueExtraction,
  type PropositionCompetence,
  type Rapprochement,
  type RelationAuDossier,
} from '@hrp/shared';
import { Inject, Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { ApiException } from '../../common/errors/api-exception';
import { createLogger } from '../../common/logger/logger';
import { requireTenantId } from '../../common/tenant/tenant-context';
import { DocumentsService, type DroitsDocuments } from '../../documents/documents.service';
import { FichiersService } from '../../fichiers/fichiers.service';
import { NotificationService } from '../../notifications/notification.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CompetencesService } from '../competences.service';
import { FOURNISSEUR_EXTRACTION, type Detection, type FournisseurExtraction } from './fournisseur';
import { texteDuDocument } from './texte';

const logger = createLogger('extraction-competences');

/** Ce que le contrôleur sait de l'appelant, lu une fois sur la requête. */
export interface ContexteExtraction {
  acteurUserId: string;
  /** Les droits documentaires — `HRP-045` décide de qui ouvre quel document. */
  documents: DroitsDocuments;
  /** La relation au dossier, déduite de la portée du droit d'extraire. */
  relation: RelationAuDossier;
  /** L'appelant peut-il ajouter au référentiel (`CREER`) ? */
  peutCreerUneCompetence: boolean;
  adresseIp: string | null;
}

const NOM = {
  email: true,
  employee: { select: { firstName: true, lastName: true } },
} as const;

type CompteNomme = {
  email: string;
  employee: { firstName: string; lastName: string } | null;
} | null;

function nommer(compte: CompteNomme): string | null {
  if (compte === null) return null;
  return compte.employee
    ? `${compte.employee.firstName} ${compte.employee.lastName}`
    : compte.email;
}

/**
 * Extraction de compétences assistée (`HRP-130`, `EXI-IA-01`).
 *
 * **Le service ne sait pas écrire une compétence.** Il lit un document,
 * le minimise, le confie au fournisseur et range des **propositions** ;
 * la seule écriture sur un dossier est celle de `CompetencesService`,
 * déclenchée par une décision humaine, proposition par proposition (`CA-1`).
 */
@Injectable()
export class ExtractionCompetencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly fichiers: FichiersService,
    private readonly competences: CompetencesService,
    private readonly notifications: NotificationService,
    @Inject(FOURNISSEUR_EXTRACTION) private readonly fournisseur: FournisseurExtraction,
  ) {}

  // -------------------------------------------------------------------------
  // Politique — CA-5, CA-6
  // -------------------------------------------------------------------------

  async politique(): Promise<PolitiqueExtraction> {
    const entreprise = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.tenant.findUnique({
          where: { id: requireTenantId() },
          select: {
            skillExtractionEnabled: true,
            skillExtractionProvider: true,
            skillExtractionAcceptedAt: true,
            skillExtractionAcceptedBy: { select: NOM },
          },
        }),
    );
    const acceptePourLuiCi =
      entreprise?.skillExtractionProvider === this.fournisseur.descripteur.code;
    const activee = entreprise?.skillExtractionEnabled === true;
    return {
      // Activée **pour ce fournisseur** : une acceptation donnée à un autre
      // ne vaut pas pour celui-ci, et la fonction se referme d'elle-même.
      active: activee && acceptePourLuiCi,
      fournisseur: this.fournisseur.descripteur,
      conditionsARenouveler: activee && !acceptePourLuiCi,
      activeeLe: activee ? (entreprise?.skillExtractionAcceptedAt?.toISOString() ?? null) : null,
      activeeParNom: activee ? nommer(entreprise?.skillExtractionAcceptedBy ?? null) : null,
    };
  }

  /**
   * Activer ou désactiver (`CA-6`). Activer exige d'accepter les conditions
   * **du fournisseur en service**, nommé : le schéma l'a déjà exigé, le
   * service vérifie que c'est bien celui-là.
   */
  async definirPolitique(
    entree: ActivationExtractionInput,
    acteurUserId: string,
  ): Promise<PolitiqueExtraction> {
    const avant = await this.politique();
    if (entree.active && entree.fournisseur !== this.fournisseur.descripteur.code) {
      throw ApiException.validation([
        {
          field: 'fournisseur',
          rule: 'extraction-fournisseur-inconnu',
          params: { attendu: this.fournisseur.descripteur.code },
        },
      ]);
    }
    if (avant.active === entree.active) return avant;

    const tenantId = requireTenantId();
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.tenant.update({
            where: { id: tenantId },
            data: entree.active
              ? {
                  skillExtractionEnabled: true,
                  skillExtractionProvider: this.fournisseur.descripteur.code,
                  skillExtractionAcceptedAt: new Date(),
                  skillExtractionAcceptedByUserId: acteurUserId,
                }
              : { skillExtractionEnabled: false },
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.MODIFIER,
              resourceType: AUDIT_RESOURCES.ENTREPRISE,
              resourceId: tenantId,
              actorUserId: acteurUserId,
              before: { extractionCompetences: avant.active },
              after: {
                extractionCompetences: entree.active,
                ...(entree.active
                  ? {
                      fournisseur: this.fournisseur.descripteur.code,
                      region: this.fournisseur.descripteur.region,
                      transmissionExterne: this.fournisseur.descripteur.transmissionExterne,
                    }
                  : {}),
              },
              reason: entree.active
                ? 'extraction de compétences assistée activée, conditions du fournisseur acceptées'
                : 'extraction de compétences assistée désactivée',
            },
            tx,
          );
        }),
    );
    return this.politique();
  }

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  async duDossier(employeId: string, contexte: ContexteExtraction): Promise<ExtractionsDuDossier> {
    const employe = await this.dossierLisible(employeId);
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.skillExtraction.findMany({
          where: { employeeId: employeId },
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: EXTRACTION_COMPLETE,
        }),
    );
    const detenues = await this.niveauxDetenus(employeId);

    return {
      politique: await this.politique(),
      niveauMax: await this.competences.niveauMax(),
      lancementPossible: employe.userId === null || employe.userId !== contexte.acteurUserId,
      extractions: lignes.map((ligne) => versExtraction(ligne, detenues)),
    };
  }

  /** `CA-4` — ce que la personne lit des analyses faites sur ses documents. */
  async surMesDocuments(employeId: string): Promise<AnalyseSurMonDocument[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.skillExtraction.findMany({
          where: { employeeId: employeId },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            documentTitle: true,
            createdAt: true,
            status: true,
            propositions: { select: { status: true } },
          },
        }),
    );
    return lignes.map((ligne) => ({
      id: ligne.id,
      documentTitre: ligne.documentTitle,
      realiseeLe: ligne.createdAt.toISOString(),
      statut: ligne.status,
      propositionsValidees: ligne.propositions.filter((p) => p.status === 'VALIDEE').length,
      propositionsRejetees: ligne.propositions.filter((p) => p.status === 'REJETEE').length,
    }));
  }

  // -------------------------------------------------------------------------
  // Lancement — CA-1, CA-4, CA-6, CA-7, CA-8
  // -------------------------------------------------------------------------

  async lancer(
    employeId: string,
    documentId: string,
    contexte: ContexteExtraction,
  ): Promise<ExtractionCompetences> {
    // CA-6 — avant toute lecture : une entreprise qui n'a rien activé ne
    // voit aucun de ses documents ouvert pour une analyse.
    const politique = await this.politique();
    if (!politique.active) {
      throw ApiException.conflict('Skill extraction is not enabled for this company', [
        {
          field: 'politique',
          rule: politique.conditionsARenouveler
            ? 'extraction-conditions-a-renouveler'
            : 'extraction-desactivee',
        },
      ]);
    }

    const employe = await this.dossierLisible(employeId);
    this.refuserSurSonPropreDossier(employe.userId, contexte.acteurUserId);

    // La visibilité du document est celle de `HRP-045`, pas une seconde :
    // lève 404 et consigne la tentative si l'appelant ne le voit pas.
    const document = await this.documents.lire(documentId, contexte.documents);
    if (document.employeId !== employeId) throw ApiException.notFound('document');

    const avantLecture = motifNonAnalysable({ ...document, type: null });
    if (avantLecture !== null) refuserDocument(avantLecture);

    const { fiche, octets } = await this.fichiers.contenu(
      await this.documents.fichierDe(document.id),
    );
    const motif = motifNonAnalysable({ ...document, type: fiche.type });
    if (motif !== null) refuserDocument(motif);

    // Lire le contenu, c'est ouvrir le document : la consultation d'un
    // document sensible se trace comme un lien émis (`HRP-045`, `CA-3`).
    await this.documents.consignerUneConsultation(document, contexte.adresseIp);

    const brut = texteDuDocument(fiche.type, octets);
    const minimise = minimiserTexte(brut ?? '', { termes: termesIdentifiants(employe) });

    let echec: MotifEchecExtraction | null = null;
    let detections: Detection[] = [];
    if (brut === null) {
      echec = 'FORMAT_NON_LISIBLE';
    } else if (minimise.texte.trim().length < 20) {
      echec = 'TEXTE_ILLISIBLE';
    } else {
      try {
        detections = await this.fournisseur.extraire({
          texte: minimise.texte,
          referentiel: await this.referentielActif(),
        });
      } catch (erreur) {
        logger.error('Le fournisseur d’extraction a échoué', {
          fournisseur: this.fournisseur.descripteur.code,
          error: (erreur as Error).message,
        });
        echec = 'FOURNISSEUR_INDISPONIBLE';
      }
    }

    const rapprochements = await this.rapprocher(detections.map((d) => d.libelle));
    const caracteresTransmis = echec === null ? minimise.texte.length : 0;
    const effacements = Object.fromEntries(
      Object.entries(minimise.effacements).filter(([, n]) => n > 0),
    ) as Partial<Record<CategorieEffacement, number>>;

    const tenantId = requireTenantId();
    const extractionId = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          const extraction = await tx.skillExtraction.create({
            data: {
              tenantId,
              employeeId: employeId,
              documentId: document.id,
              documentTitle: document.titre.slice(0, 200),
              providerCode: this.fournisseur.descripteur.code,
              status: echec === null ? 'TERMINEE' : 'ECHEC',
              failureReason: echec,
              charactersSent: caracteresTransmis,
              truncated: minimise.tronque,
              redactions: effacements,
              launchedByUserId: contexte.acteurUserId,
            },
            select: { id: true },
          });
          if (detections.length > 0) {
            await tx.skillExtractionProposal.createMany({
              data: detections.map((detection, rang) => {
                const rapprochement = rapprochements[rang] ?? null;
                return {
                  tenantId,
                  extractionId: extraction.id,
                  rank: rang,
                  detectedLabel: detection.libelle.slice(0, 120),
                  excerpt: detection.extrait.slice(0, 400),
                  confidence: Math.max(0, Math.min(100, Math.round(detection.confiance))),
                  matchedSkillId: rapprochement?.competenceId ?? null,
                  similarity: rapprochement?.similarite ?? null,
                };
              }),
            });
          }
          // L'entrée ne recopie **ni le texte ni les extraits** : un journal
          // qui garderait le CV en serait un second exemplaire, conservé
          // plus longtemps que l'écran (`HRP-099`, `HRP-111`).
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.EXTRAIRE,
              resourceType: AUDIT_RESOURCES.EXTRACTION_COMPETENCES,
              resourceId: employeId,
              actorUserId: contexte.acteurUserId,
              after: {
                extractionId: extraction.id,
                documentId: document.id,
                fournisseur: this.fournisseur.descripteur.code,
                transmissionExterne: this.fournisseur.descripteur.transmissionExterne,
                statut: echec === null ? 'TERMINEE' : 'ECHEC',
                ...(echec === null ? {} : { motifEchec: echec }),
                propositions: detections.length,
                caracteresTransmis,
                effacements: Object.values(effacements).reduce((a, b) => a + (b ?? 0), 0),
              },
            },
            tx,
          );
          return extraction.id;
        }),
    );

    // CA-4 — après le commit (`HRP-060`) : une panne du courrier ne fait
    // pas perdre l'analyse. Échec compris — le document a été lu.
    if (employe.userId !== null) {
      try {
        await this.notifications.envoyer({
          type: 'competences.extraction.employe',
          destinataires: [employe.userId],
          variables: { document: document.titre },
          resourceId: extractionId,
        });
      } catch (erreur) {
        logger.error('Information de l’employé non envoyée', {
          extractionId,
          error: (erreur as Error).message,
        });
      }
    }

    return this.lireExtraction(extractionId, employeId);
  }

  // -------------------------------------------------------------------------
  // Décision — CA-1, CA-2, CA-3
  // -------------------------------------------------------------------------

  async decider(
    propositionId: string,
    entree: DeciderPropositionInput,
    contexte: ContexteExtraction,
  ): Promise<PropositionCompetence> {
    const proposition = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.skillExtractionProposal.findFirst({
          where: { id: propositionId },
          select: {
            id: true,
            status: true,
            detectedLabel: true,
            matchedSkillId: true,
            decidedAt: true,
            decidedBy: { select: NOM },
            extraction: { select: { employeeId: true } },
          },
        }),
    );
    if (proposition === null) throw ApiException.notFound('proposition');

    const employeId = proposition.extraction.employeeId;
    const employe = await this.dossierLisible(employeId);
    this.refuserSurSonPropreDossier(employe.userId, contexte.acteurUserId);

    if (proposition.status !== 'PROPOSEE') refuserDejaTranchee(proposition);

    if (entree.decision === 'REJETER') {
      await runWithoutAuthzScope(
        async () =>
          await this.prisma.db.$transaction(async (tx) => {
            const { count } = await tx.skillExtractionProposal.updateMany({
              where: { id: propositionId, status: 'PROPOSEE' },
              data: {
                status: 'REJETEE',
                decidedByUserId: contexte.acteurUserId,
                decidedAt: new Date(),
                excerpt: null,
              },
            });
            if (count === 0) refuserDejaTranchee(null);
            await this.audit.consigner(
              {
                action: AUDIT_ACTIONS.REJETER_PROPOSITION,
                resourceType: AUDIT_RESOURCES.COMPETENCE_EMPLOYE,
                resourceId: employeId,
                actorUserId: contexte.acteurUserId,
                after: { propositionId, libelleDetecte: proposition.detectedLabel },
              },
              tx,
            );
          }),
      );
      return this.lireProposition(propositionId, employeId);
    }

    // CA-2 — créer ajoute au référentiel, et `creer` refuse un libellé déjà
    // pris : la création ne contourne pas le rapprochement.
    let competenceId: string;
    if (entree.decision === 'CREER') {
      if (!contexte.peutCreerUneCompetence) {
        throw ApiException.forbidden('Creating a skill requires the skill catalogue right', [
          { field: 'decision', rule: 'extraction-creation-non-autorisee' },
        ]);
      }
      competenceId = (
        await this.competences.creer(
          { libelle: entree.libelle, categorie: entree.categorie },
          contexte.acteurUserId,
        )
      ).id;
    } else {
      competenceId = entree.competenceId;
    }

    // La porte de `HRP-105`, et elle seule : source déduite de la relation,
    // confirmation par l'acteur, niveau borné par l'échelle. C'est elle qui
    // fait de la ligne « validée par <acteur> » (`CA-3`).
    const ligne = await this.competences.enregistrer(
      employeId,
      { competenceId, niveau: entree.niveau },
      contexte.relation,
      contexte.acteurUserId,
      { extractionAssistee: true },
    );

    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          // Conditionné au statut (`HRP-062`) : deux validations simultanées
          // n'en font qu'une. La ligne déjà écrite par la seconde est celle
          // qu'une personne habilitée venait de décider — elle reste vraie.
          const { count } = await tx.skillExtractionProposal.updateMany({
            where: { id: propositionId, status: 'PROPOSEE' },
            data: {
              status: 'VALIDEE',
              decidedByUserId: contexte.acteurUserId,
              decidedAt: new Date(),
              excerpt: null,
              employeeSkillId: ligne.id,
            },
          });
          if (count === 0) refuserDejaTranchee(null);
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.VALIDER_PROPOSITION,
              resourceType: AUDIT_RESOURCES.COMPETENCE_EMPLOYE,
              resourceId: employeId,
              actorUserId: contexte.acteurUserId,
              after: {
                propositionId,
                libelleDetecte: proposition.detectedLabel,
                competenceId,
                niveau: entree.niveau,
                rapprochementSuivi: competenceId === proposition.matchedSkillId,
                creee: entree.decision === 'CREER',
              },
            },
            tx,
          );
        }),
    );

    return this.lireProposition(propositionId, employeId);
  }

  /** Le dossier qu'une proposition concerne — pour en calculer la relation. */
  async dossierDeLaProposition(propositionId: string): Promise<string | null> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.skillExtractionProposal.findFirst({
          where: { id: propositionId },
          select: { extraction: { select: { employeeId: true } } },
        }),
    );
    return ligne?.extraction.employeeId ?? null;
  }

  // -------------------------------------------------------------------------
  // Expiration — tâche quotidienne
  // -------------------------------------------------------------------------

  /**
   * Les propositions que personne n'a tranchées expirent, et leur extrait
   * s'efface. **Sélection par un état**, jamais par « créées il y a trente
   * jours pile » (`HRP-038`) : un serveur arrêté rattrape en une passe.
   */
  async expirer(maintenant: Date): Promise<number> {
    const limite = new Date(maintenant.getTime() - PROPOSITION_DUREE_JOURS * 86_400_000);
    const { count } = await this.prisma.db.skillExtractionProposal.updateMany({
      where: { status: 'PROPOSEE', createdAt: { lt: limite } },
      data: { status: 'EXPIREE', excerpt: null },
    });
    return count;
  }

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  /** Le dossier, **sous la portée** du droit déclaré par la route : 404 sinon. */
  private async dossierLisible(employeId: string) {
    const employe = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: {
        id: true,
        userId: true,
        employeeNumber: true,
        firstName: true,
        lastName: true,
        workEmail: true,
        phone: true,
        personalPhone: true,
        personalEmail: true,
        address: true,
        postalCode: true,
        city: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
      },
    });
    if (employe === null) throw ApiException.notFound('employe');
    return employe;
  }

  /**
   * On ne fait pas analyser **son propre** document : la vérification
   * humaine que le ticket exige est celle d'un tiers, et « validée par
   * soi-même » n'en est pas une (`HRP-063`, `HRP-085`, même famille de refus).
   */
  private refuserSurSonPropreDossier(titulaire: string | null, acteur: string): void {
    if (titulaire !== null && titulaire === acteur) {
      throw ApiException.forbidden('One does not run an assisted extraction on one’s own file', [
        { field: 'employeId', rule: 'extraction-propre-dossier' },
      ]);
    }
  }

  private async referentielActif(): Promise<string[]> {
    const lignes = await this.prisma.db.skill.findMany({
      where: { status: 'ACTIVE', mergedIntoId: null },
      select: { label: true },
    });
    return lignes.map((l) => l.label);
  }

  /**
   * `CA-2` — les candidats du référentiel pour chaque libellé détecté, **en
   * une requête**. La similarité est mesurée par la base sur les libellés
   * normalisés par `hrp_normaliser_libelle` — l'auteur unique de la
   * normalisation (`HRP-105`) ; la décision est `rapprochementRetenu`.
   */
  private async rapprocher(libelles: readonly string[]): Promise<(Rapprochement | null)[]> {
    if (libelles.length === 0) return [];
    // SQL brut : l'isolation ne s'y applique pas, le `tenant_id` est posé à
    // la main (`HRP-050`).
    const lignes = await this.prisma.db.$queryRaw<
      { rang: bigint; id: string; libelle: string; similarite: number }[]
    >`
      SELECT t.rang, s.id, s.label AS libelle, s.similarite
      FROM unnest(${libelles}::text[]) WITH ORDINALITY AS t(terme, rang)
      CROSS JOIN LATERAL (
        SELECT k.id, k.label,
               round(similarity(k.label_normalized, hrp_normaliser_libelle(t.terme)) * 100)::int AS similarite
        FROM skill k
        WHERE k.tenant_id = ${requireTenantId()}::uuid
          AND k.status = 'ACTIVE' AND k.merged_into_id IS NULL
        ORDER BY similarite DESC, k.label ASC
        LIMIT 3
      ) s
    `;
    const parRang = new Map<number, CandidatRapprochement[]>();
    for (const ligne of lignes) {
      const rang = Number(ligne.rang) - 1;
      const liste = parRang.get(rang) ?? [];
      liste.push({ competenceId: ligne.id, libelle: ligne.libelle, similarite: ligne.similarite });
      parRang.set(rang, liste);
    }
    return libelles.map((_, rang) => rapprochementRetenu(parRang.get(rang) ?? []));
  }

  private async niveauxDetenus(employeId: string): Promise<Map<string, number>> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employeeSkill.findMany({
          where: { employeeId: employeId },
          select: { skillId: true, level: true },
        }),
    );
    return new Map(lignes.map((l) => [l.skillId, l.level]));
  }

  private async lireExtraction(id: string, employeId: string): Promise<ExtractionCompetences> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.skillExtraction.findFirst({
          where: { id },
          include: EXTRACTION_COMPLETE,
        }),
    );
    if (ligne === null) throw ApiException.notFound('extraction');
    return versExtraction(ligne, await this.niveauxDetenus(employeId));
  }

  private async lireProposition(id: string, employeId: string): Promise<PropositionCompetence> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.skillExtractionProposal.findFirst({
          where: { id },
          include: PROPOSITION_COMPLETE,
        }),
    );
    if (ligne === null) throw ApiException.notFound('proposition');
    return versProposition(ligne, await this.niveauxDetenus(employeId));
  }
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

const PROPOSITION_COMPLETE = {
  matchedSkill: { select: { id: true, label: true } },
  decidedBy: { select: NOM },
} as const;

const EXTRACTION_COMPLETE = {
  launchedBy: { select: NOM },
  propositions: { orderBy: { rank: 'asc' }, include: PROPOSITION_COMPLETE },
} as const;

interface LigneProposition {
  id: string;
  detectedLabel: string;
  excerpt: string | null;
  confidence: number;
  matchedSkillId: string | null;
  similarity: number | null;
  status: PropositionCompetence['statut'];
  decidedAt: Date | null;
  matchedSkill: { id: string; label: string } | null;
  decidedBy: CompteNomme;
}

function versProposition(
  ligne: LigneProposition,
  detenues: ReadonlyMap<string, number>,
): PropositionCompetence {
  const rapprochement =
    ligne.matchedSkill !== null && ligne.similarity !== null
      ? {
          competenceId: ligne.matchedSkill.id,
          libelle: ligne.matchedSkill.label,
          similarite: ligne.similarity,
          exact: ligne.similarity >= 100,
        }
      : null;
  const niveau = rapprochement === null ? undefined : detenues.get(rapprochement.competenceId);
  return {
    id: ligne.id,
    libelleDetecte: ligne.detectedLabel,
    extrait: ligne.excerpt,
    confiance: ligne.confidence,
    incertaine: ligne.confidence < CONFIANCE_INCERTAINE,
    rapprochement,
    dejaDetenue: niveau === undefined ? null : { niveau },
    statut: ligne.status,
    decideeParNom: nommer(ligne.decidedBy),
    decideeLe: ligne.decidedAt?.toISOString() ?? null,
  };
}

function versExtraction(
  ligne: {
    id: string;
    documentId: string | null;
    documentTitle: string;
    providerCode: string;
    status: ExtractionCompetences['statut'];
    failureReason: string | null;
    charactersSent: number;
    truncated: boolean;
    redactions: unknown;
    createdAt: Date;
    launchedBy: CompteNomme;
    propositions: LigneProposition[];
  },
  detenues: ReadonlyMap<string, number>,
): ExtractionCompetences {
  return {
    id: ligne.id,
    documentId: ligne.documentId,
    documentTitre: ligne.documentTitle,
    fournisseur: ligne.providerCode,
    statut: ligne.status,
    motifEchec: ligne.failureReason as MotifEchecExtraction | null,
    lanceeParNom: nommer(ligne.launchedBy),
    lanceeLe: ligne.createdAt.toISOString(),
    effacements: (ligne.redactions ?? {}) as Partial<Record<CategorieEffacement, number>>,
    caracteresTransmis: ligne.charactersSent,
    tronque: ligne.truncated,
    propositions: ligne.propositions.map((p) => versProposition(p, detenues)),
  };
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

/**
 * Ce qui identifie la personne, pour l'effacer du texte transmis (`CA-8`).
 * Le dossier sait ce qu'un motif générique ne devinerait pas : un nom, une
 * ville, le nom du contact d'urgence.
 */
function termesIdentifiants(employe: Record<string, string | null>): string[] {
  const champs = [
    'firstName',
    'lastName',
    'employeeNumber',
    'workEmail',
    'phone',
    'personalPhone',
    'personalEmail',
    'address',
    'postalCode',
    'city',
    'emergencyContactName',
    'emergencyContactPhone',
  ];
  const termes = champs.flatMap((champ) => {
    const valeur = employe[champ];
    return typeof valeur === 'string' && valeur.trim() !== '' ? [valeur] : [];
  });
  // Le nom complet dans les deux ordres : « Leïla Ben Ali », « BEN ALI Leïla ».
  if (employe['firstName'] && employe['lastName']) {
    termes.push(`${employe['firstName']} ${employe['lastName']}`);
    termes.push(`${employe['lastName']} ${employe['firstName']}`);
  }
  return termes;
}

function refuserDocument(motif: string): never {
  throw ApiException.validation([
    { field: 'documentId', rule: 'extraction-document-non-analysable', params: { motif } },
  ]);
}

function refuserDejaTranchee(
  proposition: { decidedAt: Date | null; decidedBy: CompteNomme } | null,
): never {
  // Un conflit nomme qui a tranché et quand (`HRP-062`).
  throw ApiException.conflict('This proposal has already been decided', [
    {
      field: 'statut',
      rule: 'proposition-deja-tranchee',
      params: {
        par: nommer(proposition?.decidedBy ?? null) ?? '',
        le: proposition?.decidedAt?.toISOString() ?? '',
      },
    },
  ]);
}
