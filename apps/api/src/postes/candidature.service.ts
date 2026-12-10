import {
  REFUS_CANDIDATURE,
  STATUTS_OUVERTS,
  correspondanceInterne,
  fenetreInterneClose,
  fenetreInterneClotureLe,
  informationManagerLe,
  moisRevolus,
  pourcentageDepuisScore,
  refusDeCandidature,
  verdictEligibilite,
  type CandidatureInterneInput,
  type CompetenceCitee,
  type CorrespondanceInterne,
  type DossierPourCorrespondance,
  type ExigencePoste,
  type ExigencePourCorrespondance,
  type MaCandidature,
  type MaCorrespondance,
  type MesCandidatures,
  type RefusCandidature,
  type PolitiqueMobiliteInterne,
  type PosteOuvertInterne,
  type PostesOuvertsInternes,
  type StatutCandidatureInterne,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CorrespondanceService } from './correspondance.service';
import { MobiliteService } from './mobilite.service';

/**
 * Mobilité interne vue par l'employé (HRP-112, `POS-INT-001`,
 * `EXI-POS-05`, `RG-POS-02`).
 *
 * Six décisions portent ce service.
 *
 * **Aucun endpoint n'accepte d'identifiant d'employé** : tout vit sous
 * `/moi/`, où la garde de `HRP-068` refuse ce paramètre et où le dossier
 * vient de la session. `CA-7` n'a donc **pas une ligne de code à lui** — « la
 * candidature d'un collègue » n'est pas une question que ces endpoints
 * savent poser, et l'identifiant qui voyage ici est celui du **poste** ou de
 * **ma** candidature, recoupé par le `where` avec mon dossier (`HRP-081`,
 * `HRP-090`, même forme).
 *
 * **Aucun seuil de score n'existe** (`CA-3`, `RG-POS-02`) : ni ici, ni dans
 * `refusDeCandidature`, ni dans le moteur (`HRP-110`). Un filtre qu'on
 * n'écrit pas ne s'active pas par erreur, et postuler avec une
 * correspondance faible est un droit, pas une tolérance.
 *
 * **Non éligible n'est pas invisible.** Le poste est rendu quand même, avec
 * le verdict, ses motifs et la date — un poste masqué ne s'explique pas, et
 * un salarié qui ne voit rien conclut que l'entreprise ne recrute pas
 * (`HRP-069`, `HRP-070` : une porte fermée dit pourquoi).
 *
 * **Le score est calculé par le moteur des RH, et figé à la candidature.**
 * C'est littéralement `correspondanceInterne` (`HRP-110`) : deux calculs
 * auraient fini par ne pas rendre le même chiffre à l'employé et au
 * recruteur, et c'est celui de l'écran qu'on aurait cru (`HRP-082`,
 * `HRP-107`, même engagement).
 *
 * **La politique est celle du poste, pas celle du jour** (`HRP-113`,
 * `CA-5`) : chaque poste a figé à son ouverture la version qui courait
 * alors, et c'est elle qu'on relit ici — un critère resserré en septembre
 * ne rend pas inéligible quelqu'un qui pouvait postuler en mars
 * (`HRP-078`, même instantané). Sans politique enregistrée, c'est le défaut
 * du produit, qui **n'exclut personne** (`HRP-067`, l'absence de
 * configuration est une configuration) ; la règle, elle, reste dans
 * `mobilite.ts` et nulle part ailleurs.
 *
 * **Le manager est informé, mais pas tout de suite** (`CA-4`, `CA-5`) :
 * l'échéance est calculée au serveur, **annoncée avant** la soumission puis
 * **figée** sur la ligne — une politique changée le lendemain ne doit pas
 * avancer une date qu'on a promise (`HRP-078`, même instantané).
 */
@Injectable()
export class CandidatureInterneService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly correspondance: CorrespondanceService,
    private readonly mobilite: MobiliteService,
  ) {}

  /** L'écran `POS-INT-001` en un appel (`CA-1`, `CA-2`, `CA-6`). */
  async postesOuverts(employeId: string, maintenant = new Date()): Promise<PostesOuvertsInternes> {
    const aujourdhui = jourIso(maintenant);
    const enVigueur = await this.mobilite.enVigueur();

    const [postes, moi, candidatures, ponderations] = await Promise.all([
      this.prisma.db.jobRequest.findMany({
        where: { status: { in: [...STATUTS_OUVERTS] } },
        orderBy: [{ openedAt: 'desc' }, { id: 'asc' }],
        select: SELECTION_POSTE,
      }),
      this.monDossier(employeId),
      this.mesLignes(employeId),
      this.correspondance.ponderationsEnVigueur(),
    ]);

    /*
     * Une politique par poste (`CA-5` de `HRP-113`), lues en une fois : mon
     * éligibilité peut donc différer d'une ligne à l'autre du tableau, et
     * c'est exactement ce que « la règle du jour de l'ouverture » veut dire.
     */
    const politiqueDuPoste = await this.mobilite.politiquesDesPostes(
      postes.map((poste) => poste.mobilityPolicyId),
    );
    const parPoste = new Map(candidatures.map((ligne) => [ligne.jobRequestId, ligne]));

    return {
      postes: postes.map((poste) => {
        const candidature = parPoste.get(poste.id) ?? null;
        const politique = politiqueDuPoste(poste.mobilityPolicyId);
        return this.vueDuPoste({
          poste,
          moi,
          politique,
          eligibilite: verdictEligibilite(politique, moi.eligibilite, aujourdhui),
          ponderations: ponderations.ponderations,
          candidature,
          aujourdhui,
        });
      }),
      politique: enVigueur.politique,
      politiqueParDefaut: enVigueur.parDefaut,
      aujourdhui,
    };
  }

  /** Le détail d'un poste ouvert. Un poste fermé **n'existe pas** ici : 404. */
  async lePoste(
    employeId: string,
    demandeId: string,
    maintenant = new Date(),
  ): Promise<PosteOuvertInterne> {
    const aujourdhui = jourIso(maintenant);

    const poste = await this.prisma.db.jobRequest.findFirst({
      where: { id: demandeId, status: { in: [...STATUTS_OUVERTS] } },
      select: SELECTION_POSTE,
    });
    if (poste === null) throw ApiException.notFound('poste_ouvert');

    const politique = await this.mobilite.pourUnPoste(poste.mobilityPolicyId);
    const [moi, candidature, ponderations] = await Promise.all([
      this.monDossier(employeId),
      this.prisma.db.internalApplication.findFirst({
        where: { employeeId: employeId, jobRequestId: demandeId },
        select: SELECTION_CANDIDATURE,
      }),
      this.correspondance.ponderationsEnVigueur(),
    ]);

    return this.vueDuPoste({
      poste,
      moi,
      politique,
      eligibilite: verdictEligibilite(politique, moi.eligibilite, aujourdhui),
      ponderations: ponderations.ponderations,
      candidature,
      aujourdhui,
    });
  }

  /** `CA-6` — mes candidatures, de la plus récente à la plus ancienne. */
  async mesCandidatures(employeId: string): Promise<MesCandidatures> {
    const lignes = await this.mesLignes(employeId);
    return { candidatures: lignes.map((ligne) => maCandidatureDe(ligne)) };
  }

  /**
   * Postuler (`CA-1`, `CA-3`, `CA-4`, `CA-8`).
   *
   * Le refus vient de **la fonction que l'écran a déjà appelée** pour décider
   * d'afficher le bouton (`refusDeCandidature`) : une règle rejouée au
   * serveur aurait fini par ne pas fermer les mêmes portes, et c'est celle de
   * l'écran qu'on aurait crue (`HRP-070`, `HRP-082`).
   *
   * **409 et non 422** (`HRP-061`, même arbitrage) : la saisie est bien
   * formée, c'est la situation qui s'y oppose — un 422 ferait relire le
   * formulaire là où il faut regarder le calendrier.
   *
   * **Sauf l'inéligibilité, qui est un 403** (`HRP-113`, `CA-7`) : un
   * critère d'entreprise ferme une porte à **cette personne-là**, là où une
   * fenêtre close ou une candidature déjà déposée décrivent une situation
   * que le temps change. Et **jamais 404** : le poste est affiché, avec ses
   * motifs et sa date — nier son existence après l'avoir montré serait un
   * mensonge (`HRP-085`, même partage).
   */
  async postuler(
    employeId: string,
    demandeId: string,
    input: CandidatureInterneInput,
    acteurUserId: string | null,
    maintenant = new Date(),
  ): Promise<MaCandidature> {
    const aujourdhui = jourIso(maintenant);

    /*
     * Un poste qui n'est pas ouvert n'existe pas pour cet écran : **404 et
     * non 409** (`HRP-011`, `HRP-085`). Le refus `POSTE_NON_OUVERT` reste
     * utile pour la vue — un poste qui se referme pendant la lecture — mais
     * le chemin d'écriture ne lit que l'ouvert.
     */
    const poste = await this.prisma.db.jobRequest.findFirst({
      where: { id: demandeId, status: { in: [...STATUTS_OUVERTS] } },
      select: SELECTION_POSTE,
    });
    if (poste === null) throw ApiException.notFound('poste_ouvert');

    const politique = await this.mobilite.pourUnPoste(poste.mobilityPolicyId);
    const [moi, dejaCandidat, ponderations] = await Promise.all([
      this.monDossier(employeId),
      this.prisma.db.internalApplication.count({
        where: { employeeId: employeId, jobRequestId: demandeId },
      }),
      this.correspondance.ponderationsEnVigueur(),
    ]);

    const eligibilite = verdictEligibilite(politique, moi.eligibilite, aujourdhui);
    const clotureLe = fenetreInterneClotureLe(politique, jourOuNull(poste.openedAt));

    const refus = refusDeCandidature({
      posteOuvert: true,
      fenetreClose: fenetreInterneClose(politique, jourOuNull(poste.openedAt), aujourdhui),
      fenetreClotureLe: clotureLe,
      eligible: eligibilite.eligible,
      motifsNonEligible: eligibilite.motifs,
      eligibleLe: eligibilite.eligibleLe,
      dejaCandidat: dejaCandidat > 0,
    });
    if (refus !== null) throw refuser(refus);

    const correspondance = this.maCorrespondance(poste, moi, ponderations.ponderations, aujourdhui);
    const managerInformeLe = informationManagerLe(politique, aujourdhui);

    const ligne = await this.prisma.db.$transaction(async (tx) => {
      const creee = await tx.internalApplication.create({
        data: {
          tenantId: requireTenantId(),
          jobRequestId: poste.id,
          employeeId: employeId,
          motivation: input.motivation,
          ...(correspondance === null
            ? {}
            : {
                scoreCentiemes: correspondance.scoreCentiemes,
                scoreBaseCentiemes: correspondance.baseCentiemes,
              }),
          managerNotifyOn: new Date(`${managerInformeLe}T00:00:00.000Z`),
        },
        select: SELECTION_CANDIDATURE,
      });

      /*
       * Dans la transaction (`HRP-026`) : une candidature annulée ne doit pas
       * laisser la trace d'un geste qui n'a pas eu lieu. L'`after` porte le
       * score figé et **l'échéance d'information du manager** — « lui
       * avait-on annoncé la date ? » est ce qu'une contestation vient
       * vérifier.
       */
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.CANDIDATURE_INTERNE,
          resourceId: creee.id,
          actorUserId: acteurUserId,
          before: null,
          after: {
            demandeId: poste.id,
            intitule: poste.title,
            scoreCentiemes: correspondance?.scoreCentiemes ?? null,
            baseCentiemes: correspondance?.baseCentiemes ?? null,
            managerInformeLe,
          },
        },
        tx,
      );

      return creee;
    });

    return maCandidatureDe(ligne);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Mon dossier, **hors portée** (`HRP-081`, `mon-dossier.ts`, même raison) :
   * la portée d'un manager est son équipe, où il ne figure pas.
   *
   * Les deux dates d'ancienneté viennent de `CorrespondanceService`, qui les
   * lit déjà pour classer : deux lectures auraient fini par ne pas compter
   * l'ancienneté pareil (`HRP-110`, `CA-5` de `HRP-043` — une entrée corrigée
   * n'a jamais eu lieu).
   */
  private async monDossier(employeId: string): Promise<MonDossier> {
    const employe = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findFirst({
          where: { id: employeId, tenantId: requireTenantId() },
          select: {
            id: true,
            status: true,
            hireDate: true,
            departmentId: true,
            competences: { select: { skillId: true, level: true } },
          },
        }),
    );
    if (employe === null) throw ApiException.notFound('employe');

    const [entreesDepartement, entreesPoste, derniereEvaluation] = await Promise.all([
      this.correspondance.dernierChangement('DEPARTEMENT', [employeId]),
      this.correspondance.dernierChangement('POSTE', [employeId]),
      this.derniereEvaluationFinalisee(employeId),
    ]);

    const embaucheLe = jourIso(employe.hireDate);

    return {
      employeId: employe.id,
      departementId: employe.departmentId,
      competences: employe.competences.map((competence) => ({
        competenceId: competence.skillId,
        niveau: competence.level,
      })),
      dansLeDepartementDepuis: jourOuNull(entreesDepartement.get(employeId)) ?? embaucheLe,
      dansLePosteDepuis: jourOuNull(entreesPoste.get(employeId)) ?? embaucheLe,
      eligibilite: {
        statut: employe.status,
        embaucheLe,
        dansLePosteDepuis: jourOuNull(entreesPoste.get(employeId)) ?? embaucheLe,
        dernierPourcentageDixiemes: derniereEvaluation,
      },
    };
  }

  /**
   * Ma dernière note, en **pourcentage** et non en points (`HRP-094`).
   *
   * Deux grilles n'ont pas la même échelle, et un seuil exprimé en points se
   * serait appliqué de travers dès qu'une campagne change de modèle ; le
   * pourcentage se compare toujours, et il se **déduit du score publié**
   * plutôt que de la somme exacte (`HRP-083`) — c'est celui que l'intéressé
   * lit sur son évaluation.
   *
   * **Seul le finalisé compte** : un score encore provisoire changerait
   * entre deux lectures, et une évaluation non arrêtée n'est pas une
   * décision de l'entreprise (`HRP-086`). **Jamais évalué n'est pas
   * insuffisant** : `null` remonte tel quel, et `verdictEligibilite` n'en
   * tire aucun refus — une politique qui en ferait un refus exclurait les
   * nouveaux arrivants deux fois.
   */
  private async derniereEvaluationFinalisee(employeId: string): Promise<number | null> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.evaluation.findFirst({
          where: {
            employeeId: employeId,
            status: 'FINALIZED',
            scoreHundredths: { not: null },
          },
          orderBy: [{ finalizedAt: 'desc' }, { id: 'desc' }],
          select: { scoreHundredths: true, template: { select: { scaleMax: true } } },
        }),
    );
    if (ligne?.scoreHundredths == null) return null;

    return pourcentageDepuisScore(ligne.scoreHundredths, ligne.template.scaleMax);
  }

  private async mesLignes(employeId: string): Promise<readonly LigneCandidature[]> {
    return this.prisma.db.internalApplication.findMany({
      where: { employeeId: employeId },
      orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }],
      select: SELECTION_CANDIDATURE,
    });
  }

  /** La vue d'un poste pour moi : exigences, correspondance, refus. */
  private vueDuPoste(entree: {
    poste: PosteLu;
    moi: MonDossier;
    politique: PolitiqueMobiliteInterne;
    eligibilite: ReturnType<typeof verdictEligibilite>;
    ponderations: Parameters<typeof correspondanceInterne>[2];
    candidature: LigneCandidature | null;
    aujourdhui: string;
  }): PosteOuvertInterne {
    const { poste, moi, politique, eligibilite, ponderations, candidature, aujourdhui } = entree;

    const ouvertLe = jourOuNull(poste.openedAt);
    const clotureLe = fenetreInterneClotureLe(politique, ouvertLe);
    const close = fenetreInterneClose(politique, ouvertLe, aujourdhui);

    const correspondance = this.maCorrespondance(poste, moi, ponderations, aujourdhui);

    return {
      demandeId: poste.id,
      intitule: poste.title,
      departement:
        poste.department === null
          ? null
          : { id: poste.department.id, libelle: poste.department.name },
      typeContrat: poste.contractType as PosteOuvertInterne['typeContrat'],
      missions: poste.missions,
      experienceMinAnnees: poste.minExperienceYears,
      dateSouhaitee: jourOuNull(poste.desiredStartDate),
      ouvertLe,
      fenetreClotureLe: clotureLe,
      fenetreClose: close,
      exigences: exigencesDe(poste),
      correspondance: correspondance === null ? null : citerCorrespondance(correspondance, poste),
      eligibilite,
      maCandidature: candidature === null ? null : maCandidatureDe(candidature),
      refus: refusDeCandidature({
        posteOuvert: true,
        fenetreClose: close,
        fenetreClotureLe: clotureLe,
        eligible: eligibilite.eligible,
        motifsNonEligible: eligibilite.motifs,
        eligibleLe: eligibilite.eligibleLe,
        dejaCandidat: candidature !== null,
      }),
    };
  }

  /**
   * Mon score pour ce poste — **le moteur de `HRP-110`, tel quel**.
   *
   * `null` quand le poste n'exige aucune compétence : rien d'exigé n'est pas
   * zéro (`HRP-083`, `HRP-107`), et afficher « 0 % » devant un poste sans
   * exigence décrirait un écart qui n'existe pas.
   */
  private maCorrespondance(
    poste: PosteLu,
    moi: MonDossier,
    ponderations: Parameters<typeof correspondanceInterne>[2],
    aujourdhui: string,
  ): CorrespondanceInterne | null {
    if (poste.skills.length === 0) return null;

    const exigences: ExigencePourCorrespondance[] = poste.skills.map((exigence) => ({
      competenceId: exigence.skillId,
      exigence: exigence.requirement as ExigencePourCorrespondance['exigence'],
      niveauMin: exigence.minLevel,
    }));

    const dossier: DossierPourCorrespondance = {
      employeId: moi.employeId,
      competences: moi.competences,
      // Même règle que le classement des RH : l'expérience du domaine est le
      // séjour **en cours** dans le département du poste, zéro ailleurs.
      moisDansLeDomaine:
        moi.departementId !== null && moi.departementId === poste.departmentId
          ? moisEntre(moi.dansLeDepartementDepuis, aujourdhui)
          : 0,
      moisDansLePosteActuel: moisEntre(moi.dansLePosteDepuis, aujourdhui),
    };

    return correspondanceInterne(exigences, dossier, ponderations);
  }
}

// ---------------------------------------------------------------------------
// Lectures et projections
// ---------------------------------------------------------------------------

/**
 * Ce qu'un poste ouvert laisse voir à un salarié.
 *
 * **Ni budget, ni manager recruteur, ni candidats** : la fourchette est
 * fermée par une permission qu'aucun salarié ne détient (`HRP-106`, `CA-7`),
 * et le `select` ne la demande pas — un champ qu'on ne lit pas ne fuit pas
 * par un journal de requêtes (`HRP-072`, même seconde fermeture).
 */
const SELECTION_POSTE = {
  id: true,
  title: true,
  contractType: true,
  missions: true,
  minExperienceYears: true,
  desiredStartDate: true,
  openedAt: true,
  // La version de politique figée à l'ouverture (`HRP-113`, `CA-5`).
  mobilityPolicyId: true,
  departmentId: true,
  department: { select: { id: true, name: true } },
  skills: {
    select: {
      skillId: true,
      requirement: true,
      minLevel: true,
      skill: { select: { label: true } },
    },
  },
} as const;

const SELECTION_CANDIDATURE = {
  id: true,
  jobRequestId: true,
  status: true,
  motivation: true,
  scoreCentiemes: true,
  scoreBaseCentiemes: true,
  submittedAt: true,
  managerNotifyOn: true,
  managerNotifiedAt: true,
  jobRequest: { select: { title: true } },
} as const;

interface PosteLu {
  id: string;
  title: string;
  contractType: string;
  missions: string | null;
  minExperienceYears: number | null;
  desiredStartDate: Date | null;
  openedAt: Date | null;
  mobilityPolicyId: string | null;
  departmentId: string;
  department: { id: string; name: string } | null;
  skills: readonly {
    skillId: string;
    requirement: string;
    minLevel: number;
    skill: { label: string };
  }[];
}

interface LigneCandidature {
  id: string;
  jobRequestId: string;
  status: string;
  motivation: string;
  scoreCentiemes: number | null;
  scoreBaseCentiemes: number | null;
  submittedAt: Date;
  managerNotifyOn: Date;
  managerNotifiedAt: Date | null;
  jobRequest: { title: string };
}

interface MonDossier {
  employeId: string;
  departementId: string | null;
  competences: readonly { competenceId: string; niveau: number }[];
  dansLeDepartementDepuis: string;
  dansLePosteDepuis: string;
  eligibilite: Parameters<typeof verdictEligibilite>[1];
}

function exigencesDe(poste: PosteLu): readonly ExigencePoste[] {
  return poste.skills.map((exigence) => ({
    competenceId: exigence.skillId,
    libelle: exigence.skill.label,
    exigence: exigence.requirement as ExigencePoste['exigence'],
    niveauMin: exigence.minLevel,
  }));
}

/**
 * Le score, ses compétences **nommées**, et rien d'autre.
 *
 * Les libellés viennent des exigences du poste, qui sont exactement les
 * compétences qu'une correspondance peut citer (`HRP-111`, même lecture).
 */
function citerCorrespondance(
  correspondance: CorrespondanceInterne,
  poste: PosteLu,
): MaCorrespondance {
  const libelles = new Map(
    poste.skills.map((exigence) => [exigence.skillId, exigence.skill.label]),
  );
  const citer = (competenceId: string): CompetenceCitee => ({
    competenceId,
    libelle: libelles.get(competenceId) ?? competenceId,
  });

  return {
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
 * Le refus, traduit en exception.
 *
 * **Une seule traduction** pour les deux portes (`postuler` et la vue), si
 * bien qu'un refus ajouté demain ne peut pas sortir en 409 d'un côté et en
 * 403 de l'autre (`HRP-062`, `HRP-098`, même engagement). Le code et ses
 * paramètres voyagent tels quels : c'est l'écran qui les met en français
 * (ADR 0002, `HRP-097`).
 */
function refuser(refus: RefusCandidature): ApiException {
  const details = [
    { field: 'statut', rule: refus.regle, ...(refus.params ? { params: refus.params } : {}) },
  ];
  return refus.regle === REFUS_CANDIDATURE.NON_ELIGIBLE
    ? ApiException.forbidden(refus.regle, details)
    : ApiException.conflict(refus.regle, details);
}

function maCandidatureDe(ligne: LigneCandidature): MaCandidature {
  const managerInformeLe = jourIso(ligne.managerNotifyOn);
  return {
    id: ligne.id,
    demandeId: ligne.jobRequestId,
    intitule: ligne.jobRequest.title,
    statut: ligne.status as StatutCandidatureInterne,
    soumiseLe: jourIso(ligne.submittedAt),
    motivation: ligne.motivation,
    scoreCentiemes: ligne.scoreCentiemes,
    scoreBaseCentiemes: ligne.scoreBaseCentiemes,
    managerInformeLe,
    /*
     * **Le fait, pas la date comparée à l'écran** : l'horloge d'un poste mal
     * réglé ne décide de rien (`HRP-046`, `HRP-081`). `managerNotifiedAt`
     * est posé par la tâche ; tant qu'il est nul, l'échéance peut avoir été
     * atteinte sans que la tâche soit passée, et c'est ce que l'employé doit
     * lire — « pas encore », plutôt qu'un « c'est fait » prématuré. D'où une
     * lecture du fait et non une comparaison de dates.
     */
    managerInforme: ligne.managerNotifiedAt !== null,
  };
}

function jourIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function jourOuNull(date: Date | null | undefined): string | null {
  return date == null ? null : jourIso(date);
}

/** Mois révolus — la fonction de `HRP-078`, celle que `HRP-110` emploie. */
function moisEntre(depuis: string, jusqua: string): number {
  return Math.max(0, moisRevolus(depuis, jusqua));
}
