import {
  NOTIFICATION_TYPES,
  PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT,
  classerCorrespondances,
  moisRevolus,
  type CompetenceCitee,
  type CorrespondanceInterne,
  type CorrespondancePoste,
  type CorrespondanceQuery,
  type DossierPourCorrespondance,
  type ExigencePourCorrespondance,
  type LigneCorrespondance,
  type PonderationsCorrespondanceFiche,
  type PonderationsCorrespondanceInput,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Moteur de correspondance interne (`HRP-110`, `EXI-POS-04`, `RG-POS-02`).
 *
 * Le calcul lui-même est une **fonction pure** (`classerCorrespondances`) :
 * ce service ne fait que réunir ce qu'elle regarde — les exigences du poste,
 * les compétences détenues, deux durées — et il le fait en **quatre requêtes
 * fixes**, quel que soit l'effectif (`CA-6`). Un service qui calculerait
 * aurait rendu `CA-8` invérifiable : on ne rejoue pas une requête pour
 * démontrer un déterminisme.
 *
 * **Aucune exclusion par le score** (`CA-4`) : le seul filtre est celui des
 * statuts (`CA-7`), posé dans le `where` et non après coup. Il n'existe dans
 * ce fichier aucun paramètre de seuil — un filtre qu'on n'écrit pas ne
 * s'active pas par erreur.
 *
 * **La portée est levée** (`HRP-041`, `HRP-057`, `HRP-107`, même arbitrage) :
 * un responsable RH dont l'attribution porte sur un site classerait sinon ce
 * seul site, ce qui est l'inverse de « identifier des candidats internes
 * avant de recruter à l'extérieur ». Ce qui rend la levée acceptable est que
 * l'accès à cette liste est **gardé par l'endpoint** de `HRP-111`, qui porte
 * sa permission et consigne la consultation — ici, rien ne sort de la base
 * sans qu'on soit déjà passé par cette porte.
 *
 * **Les deux durées se lisent dans l'historique** (`HRP-043`) en deux
 * agrégats, jamais une requête par dossier : « depuis quand est-il dans ce
 * département » et « depuis quand dans ce poste » sont deux `groupBy` sur
 * `employee_history`, et le repli est la date d'embauche — un dossier sans
 * aucun changement n'a pas une ancienneté nulle, il n'a jamais bougé.
 */
@Injectable()
export class CorrespondanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * Classe les dossiers de l'entreprise pour un poste (`HRP-111`, `CA-1`).
   *
   * Le résultat est **complet et ordonné** : autant de lignes que de dossiers
   * retenus par `CA-7` de `HRP-110`, du meilleur score au moins bon, les ex
   * æquo départagés par identifiant (`CA-8`).
   *
   * Le **filtre d'affichage restreint la liste, jamais les scores** (`CA-7`,
   * `HRP-111`) — et ce n'est pas une promesse tenue à la main : un score se
   * calcule sur un dossier et un poste, sans regarder les autres dossiers, si
   * bien qu'aucune valeur de ce filtre ne peut en changer un. Il est donc
   * posé dans le `where`, là où il coûte le moins.
   *
   * **La consultation est consignée** (`CA-6`) : ouvrir cet écran revient à
   * lire le profil de compétences de chaque employé, et c'est la seule
   * lecture du produit à l'être avec les documents sensibles (`HRP-045`) et
   * les exports (`HRP-042`). L'entrée nomme le poste et **combien de
   * dossiers** ont été classés, pas qui — un journal d'audit qui recopierait
   * la liste serait un second exemplaire de ce qu'il protège.
   */
  async pourLaDemande(
    demandeId: string,
    perimetre: CorrespondanceQuery,
    acteurUserId: string | null,
  ): Promise<CorrespondancePoste> {
    const demande = await this.prisma.db.jobRequest.findFirst({
      where: { id: demandeId },
      select: {
        id: true,
        title: true,
        departmentId: true,
        skills: {
          select: {
            skillId: true,
            requirement: true,
            minLevel: true,
            skill: { select: { label: true } },
          },
        },
      },
    });
    // La portée a déjà parlé : hors périmètre, la demande n'existe pas
    // (`HRP-011`, `HRP-085`).
    if (demande === null) throw ApiException.notFound('demande_poste');

    const exigences: ExigencePourCorrespondance[] = demande.skills.map((exigence) => ({
      competenceId: exigence.skillId,
      exigence: exigence.requirement as ExigencePourCorrespondance['exigence'],
      niveauMin: exigence.minLevel,
    }));
    const libelles = new Map(
      demande.skills.map((exigence) => [exigence.skillId, exigence.skill.label]),
    );

    const [dossiers, ponderations] = await Promise.all([
      this.dossiers(demande.departmentId, exigences, perimetre),
      this.ponderationsEnVigueur(),
    ]);

    const classement = classerCorrespondances(exigences, dossiers, ponderations.ponderations);

    await this.audit.consigner({
      action: AUDIT_ACTIONS.CONSULTER,
      resourceType: AUDIT_RESOURCES.CORRESPONDANCE_POSTE,
      resourceId: demande.id,
      actorUserId: acteurUserId,
      before: null,
      after: {
        intitule: demande.title,
        dossiersClasses: classement.length,
        ...(perimetre.departementId === undefined
          ? {}
          : { departementId: perimetre.departementId }),
        ...(perimetre.siteId === undefined ? {} : { siteId: perimetre.siteId }),
      },
    });

    const identites = new Map(dossiers.map((dossier) => [dossier.employeId, dossier]));

    return {
      demandeId: demande.id,
      intitule: demande.title,
      ponderations: ponderations.ponderations,
      ponderationsParDefaut: ponderations.parDefaut,
      exigences: demande.skills.map((exigence) => ({
        competenceId: exigence.skillId,
        libelle: exigence.skill.label,
        exigence: exigence.requirement as 'REQUISE' | 'SOUHAITEE',
        niveauMin: exigence.minLevel,
      })),
      lignes: classement.map((correspondance) =>
        ligneDe(correspondance, identites.get(correspondance.employeId), libelles),
      ),
      effectifConsidere: classement.length,
    };
  }

  /**
   * Invite un employé à postuler (`CA-4`).
   *
   * **Rien n'est créé**, et c'est une impossibilité de structure plutôt
   * qu'une précaution (`HRP-072`, `HRP-090`, `HRP-110`, même technique) : il
   * n'existe aucune table de candidature avant `HRP-112`, et ce service n'a
   * aucun chemin d'écriture ailleurs que dans le journal. « La candidature
   * reste un acte de l'employé » ne se vérifie pas en relisant ce code, il
   * n'y a rien à y relire.
   *
   * La **déduplication vient de la base** (`HRP-028`) : inviter deux fois ne
   * crée pas deux notifications tant que la première n'est pas lue. Et le
   * lien mène à **son** écran (`/moi/postes`), pas à la demande que les RH
   * pilotent — sa portée `propre` lui répondrait 404 (`HRP-031`).
   */
  async inviter(demandeId: string, employeId: string, acteurUserId: string | null): Promise<void> {
    const demande = await this.prisma.db.jobRequest.findFirst({
      where: { id: demandeId },
      select: { id: true, title: true },
    });
    if (demande === null) throw ApiException.notFound('demande_poste');

    /*
     * Le dossier se lit **hors portée**, comme la liste : on invite une
     * personne qu'on vient d'y voir, et la lui refuser au moment de l'inviter
     * aurait répondu 404 devant une ligne affichée (`HRP-092`, même piège).
     */
    const employe = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findFirst({
          where: { id: employeId, tenantId: requireTenantId() },
          select: { id: true, userId: true },
        }),
    );
    if (employe === null) throw ApiException.notFound('employe');

    await this.audit.consigner({
      action: AUDIT_ACTIONS.INVITER,
      resourceType: AUDIT_RESOURCES.CORRESPONDANCE_POSTE,
      resourceId: demande.id,
      actorUserId: acteurUserId,
      before: null,
      after: { employeId: employe.id, intitule: demande.title },
    });

    // Hors transaction (`HRP-060`) : une panne du service de courriel ne doit
    // pas faire perdre la trace de l'invitation. Un dossier sans compte ne
    // reçoit rien — et c'est l'audit qui garde que l'invitation a été voulue.
    if (employe.userId === null) return;

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.POSTES_POSTE_PROPOSE,
      destinataires: [employe.userId],
      variables: { intitule: demande.title },
      resourceId: demande.id,
    });
  }

  // -------------------------------------------------------------------------
  // Les dossiers regardés
  // -------------------------------------------------------------------------

  private async dossiers(
    departementDuPoste: string,
    exigences: readonly ExigencePourCorrespondance[],
    perimetre: CorrespondanceQuery = {},
  ): Promise<readonly DossierClasse[]> {
    const competencesExigees = exigences.map((exigence) => exigence.competenceId);

    /*
     * `await` **à l'intérieur** de `runWithoutAuthzScope` : une promesse
     * Prisma ne s'exécute qu'à sa résolution, et la rendre sans l'attendre
     * repasserait par la portée qu'on croyait avoir quittée (`HRP-092`).
     */
    const employes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findMany({
          where: {
            tenantId: requireTenantId(),
            status: { in: [...STATUTS_CANDIDATS] },
            ...(perimetre.departementId === undefined
              ? {}
              : { departmentId: perimetre.departementId }),
            ...(perimetre.siteId === undefined ? {} : { siteId: perimetre.siteId }),
          },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            jobTitle: true,
            hireDate: true,
            departmentId: true,
            siteId: true,
            department: { select: { id: true, name: true } },
            // **Seulement les compétences exigées** : charger tout le
            // référentiel détenu de deux mille dossiers pour n'en lire que
            // trois serait le N+1 écrit en une seule requête.
            competences: {
              where: { skillId: { in: competencesExigees } },
              select: { skillId: true, level: true },
            },
          },
        }),
    );

    const [entreesDepartement, entreesPoste] = await Promise.all([
      this.dernierChangement('DEPARTEMENT'),
      this.dernierChangement('POSTE'),
    ]);

    const aujourdhui = jourIso(new Date());

    return employes.map((employe) => ({
      employeId: employe.id,
      nom: `${employe.firstName} ${employe.lastName}`,
      posteActuel: employe.jobTitle,
      departement: employe.department,
      siteId: employe.siteId,
      competences: employe.competences.map((competence) => ({
        competenceId: competence.skillId,
        niveau: competence.level,
      })),
      /*
       * **L'expérience dans le domaine est le temps passé dans le
       * département du poste**, et elle vaut zéro ailleurs.
       *
       * Écart assumé avec une lecture plus riche — « additionner tous les
       * passages dans ce département au fil de l'historique » — qui aurait
       * demandé de reconstituer chaque parcours ligne à ligne : quatre
       * requêtes fixes deviennent alors un parcours de l'historique entier
       * de l'entreprise, et `CA-6` ne tiendrait qu'à la taille du jeu de
       * test. Le séjour **en cours** est ce qui décrit le mieux « connaît ce
       * métier aujourd'hui », et c'est une information que l'employé peut
       * vérifier sur sa propre fiche — ce que `RG-POS-02` demande.
       */
      moisDansLeDomaine:
        employe.departmentId === departementDuPoste
          ? moisDepuis(entreesDepartement.get(employe.id) ?? employe.hireDate, aujourdhui)
          : 0,
      moisDansLePosteActuel: moisDepuis(
        entreesPoste.get(employe.id) ?? employe.hireDate,
        aujourdhui,
      ),
    }));
  }

  /**
   * Le dernier changement **appliqué** de ce type, par dossier.
   *
   * Un `groupBy` et non une requête par employé (`CA-6`). Seuls les effets
   * **appliqués** comptent : une mutation décidée en mars pour juillet ne
   * remet pas l'ancienneté à zéro en mars (`HRP-043`), et une entrée
   * **corrigée** n'a jamais eu lieu (`CA-5` de `HRP-043`).
   */
  async dernierChangement(
    type: 'DEPARTEMENT' | 'POSTE',
    /**
     * Restreint à ces dossiers, ou tous. `HRP-112` passe **le sien** : « depuis
     * quand suis-je dans ce poste » est la même question que celle du
     * classement, et deux lectures auraient fini par ne pas compter
     * l'ancienneté pareil — notamment sur une entrée corrigée (`HRP-043`).
     */
    employeIds?: readonly string[],
  ): Promise<Map<string, Date>> {
    const entrees = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employeeHistory.groupBy({
          by: ['employeeId'],
          where: {
            tenantId: requireTenantId(),
            changeType: type,
            appliedAt: { not: null },
            correctedAt: null,
            ...(employeIds === undefined ? {} : { employeeId: { in: [...employeIds] } }),
          },
          _max: { effectiveDate: true },
        }),
    );

    return new Map(
      entrees.flatMap((entree) =>
        entree._max.effectiveDate === null ? [] : [[entree.employeeId, entree._max.effectiveDate]],
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Les pondérations (`CA-3`)
  // -------------------------------------------------------------------------

  /**
   * Les pondérations en vigueur.
   *
   * **L'absence de configuration est une configuration** (`HRP-067`, même
   * forme) : sans ligne, les 50/20/20/10 du produit s'appliquent, et
   * `parDefaut` dit laquelle des deux situations on regarde — sans ce
   * drapeau, l'écran ne pourrait pas distinguer « nous avons choisi ces
   * chiffres » de « nous n'avons jamais regardé » (`HRP-040`, même soin).
   */
  async ponderationsEnVigueur(): Promise<PonderationsCorrespondanceFiche> {
    const ligne = await this.prisma.db.jobMatchWeighting.findFirst({});
    if (ligne === null) {
      return {
        ponderations: PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT,
        parDefaut: true,
        majLe: null,
      };
    }

    return {
      ponderations: {
        COMPETENCES_REQUISES: ligne.requiredSkills,
        COMPETENCES_SOUHAITEES: ligne.desiredSkills,
        EXPERIENCE_DOMAINE: ligne.domainExperience,
        ANCIENNETE_POSTE: ligne.currentRoleSeniority,
      },
      parDefaut: false,
      majLe: ligne.updatedAt.toISOString(),
    };
  }

  /**
   * Enregistre les pondérations.
   *
   * **La somme est déjà refusée par le schéma** (`CA-3`) et reposée en base :
   * ce service n'ajoute pas un troisième contrôle, il écrit. L'écriture est
   * un `upsert` — il n'y a qu'un jeu en vigueur par entreprise, et « créer ou
   * modifier » n'est pas une décision que l'appelant ait à prendre.
   *
   * **Consignée au journal d'audit**, à l'inverse de ce que la spécification
   * du ticket annonçait (« Audit : — ») : changer ces quatre nombres reclasse
   * tous les candidats de tous les postes, et « pourquoi ai-je glissé de la
   * troisième à la onzième place ? » est exactement ce qu'une contestation
   * vient vérifier (`HRP-080`, même arbitrage sur une tentative refusée).
   */
  async enregistrerPonderations(
    input: PonderationsCorrespondanceInput,
    acteurUserId: string | null,
  ): Promise<PonderationsCorrespondanceFiche> {
    const avant = await this.ponderationsEnVigueur();
    const colonnes = {
      requiredSkills: input.COMPETENCES_REQUISES,
      desiredSkills: input.COMPETENCES_SOUHAITEES,
      domainExperience: input.EXPERIENCE_DOMAINE,
      currentRoleSeniority: input.ANCIENNETE_POSTE,
    };

    const tenantId = requireTenantId();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.jobMatchWeighting.upsert({
        where: { tenantId },
        create: { tenantId, ...colonnes },
        update: colonnes,
      });

      // Dans la transaction : une écriture annulée ne doit pas laisser la
      // trace d'un fait qui n'a pas eu lieu (`HRP-026`).
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.MODIFIER,
          resourceType: AUDIT_RESOURCES.PONDERATION_CORRESPONDANCE,
          resourceId: tenantId,
          actorUserId: acteurUserId,
          before: { ...avant.ponderations, parDefaut: avant.parDefaut },
          after: { ...input },
        },
        tx,
      );
    });

    return this.ponderationsEnVigueur();
  }
}

/**
 * Un dossier tel que ce service le réunit : ce que le **moteur** regarde
 * (`DossierPourCorrespondance`) et ce que l'**écran** affiche.
 *
 * Les deux voyagent ensemble parce qu'ils viennent de la même requête ; le
 * moteur, lui, ne voit que la part qu'il a le droit de regarder — il ne
 * reçoit ni nom ni poste, et ne peut donc pas s'en servir pour classer
 * (`HRP-072`, la part déclarée au point d'appel).
 */
interface DossierClasse extends DossierPourCorrespondance {
  nom: string;
  posteActuel: string | null;
  departement: { id: string; name: string } | null;
  siteId: string | null;
}

/** Une ligne de la liste : le score, et de quoi situer la personne. */
function ligneDe(
  correspondance: CorrespondanceInterne,
  dossier: DossierClasse | undefined,
  libelles: ReadonlyMap<string, string>,
): LigneCorrespondance {
  const citer = (competenceId: string): CompetenceCitee => ({
    competenceId,
    // Le libellé vient des exigences du poste, qui sont exactement les
    // compétences que cette ligne peut citer : une compétence détenue hors
    // du poste n'entre dans aucune de ces trois listes.
    libelle: libelles.get(competenceId) ?? competenceId,
  });

  return {
    employeId: correspondance.employeId,
    nom: dossier?.nom ?? '',
    posteActuel: dossier?.posteActuel ?? null,
    departement:
      dossier?.departement == null
        ? null
        : { id: dossier.departement.id, libelle: dossier.departement.name },
    siteId: dossier?.siteId ?? null,
    scoreCentiemes: correspondance.scoreCentiemes,
    baseCentiemes: correspondance.baseCentiemes,
    redistribue: correspondance.redistribue,
    contributions: correspondance.contributions,
    competencesPresentes: correspondance.competencesPresentes.map(citer),
    competencesManquantes: correspondance.competencesManquantes.map(citer),
    ecartsNiveau: correspondance.ecartsNiveau.map((ecart) => ({
      ...citer(ecart.competenceId),
      niveauRequis: ecart.niveauRequis,
      niveauDetenu: ecart.niveauDetenu,
    })),
  };
}

/**
 * Qui entre dans la correspondance (`CA-7`).
 *
 * Une **liste déclarée** et non « tout sauf parti » (`HRP-080`, `HRP-088`,
 * `HRP-107`) : une négation aurait fait entrer d'office tout statut ajouté
 * demain, sans que personne ait décidé qu'il le devait.
 */
const STATUTS_CANDIDATS = ['ACTIVE', 'NOTICE'] as const;

/** Mois révolus depuis une date civile — la fonction de `HRP-078`, réutilisée. */
function moisDepuis(depuis: Date, aujourdhui: string): number {
  return Math.max(0, moisRevolus(jourIso(depuis), aujourdhui));
}

function jourIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}
