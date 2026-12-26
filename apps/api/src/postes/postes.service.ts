import { Injectable } from '@nestjs/common';
import {
  fenetreInterneClose,
  fenetreInterneClotureLe,
  refusPublicationExterne,
  type PolitiqueMobiliteInterne,
  NOTIFICATION_TYPES,
  PERMISSIONS,
  appliquerModelePoste,
  REFUS_DEMANDE_POSTE,
  SCOPES,
  ancienneteEnJours,
  delaiRecrutementEnCentiemes,
  entreeDansLEtat,
  posteSansOuverture,
  toSkipTake,
  grantedScope,
  comptesEcartesDeLaDecision,
  fourchetteCoherente,
  prochaineEtape,
  transitionDemandePoste,
  verdictDecisionPoste,
  type CreerDemandePosteInput,
  type DemandePosteFiche,
  type DemandePosteLigne,
  type DecisionPosteFiche,
  type EtapeWorkflow,
  type ExigencePosteFiche,
  type FaitsDemande,
  type GesteDemandePoste,
  type ListerDemandesPosteInput,
  type ModifierDemandePosteInput,
  type Paginated,
  type PostePilotageLigne,
  type ReferentielDemandePoste,
  type StatutDemandePoste,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { HierarchyService } from '../authz/hierarchy.service';
import type { ActeurAutorise } from '../authz/scope.service';
import type { ClientTransactionPoste } from './transaction';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { MobiliteService } from './mobilite.service';
import { ModelesPosteService } from './modeles.service';
import { WorkflowService, premiereEtape, type ResolutionEtape } from '../workflow/workflow.service';

/**
 * Demande de poste et son circuit (HRP-106, `EXI-POS-01`, `RG-POS-01`).
 *
 * Six décisions portent ce service.
 *
 * **`RG-POS-01` n'est pas un contrôle, c'est la forme de la machine à
 * états.** Ouvrir ne figure dans la table des transitions que depuis
 * « validée » et « ouverte en interne» : il n'existe aucun chemin par lequel
 * un brouillon s'ouvre, et `CA-1` tient sans qu'une ligne la vérifie. Elle
 * est reposée en base par un déclencheur, parce que l'écran n'est pas le seul
 * chemin d'écriture (`HRP-035`, `HRP-084`, `HRP-091`).
 *
 * **Le circuit est celui de `HRP-067`, repris et non réécrit.** Ce que la
 * reprise a coûté : la population de recours était câblée sur les congés, et
 * elle est désormais déclarée par domaine. Ce qu'elle a rapporté : les
 * conditions d'étape, le report au niveau supérieur et le versionnement
 * marchent ici sans une ligne de plus.
 *
 * **L'absence de circuit est un circuit** (`HRP-067`, `CA-1`) : sans version
 * enregistrée, une étape implicite « le manager du recruteur » s'applique. Une
 * entreprise n'a rien à configurer pour que `RG-POS-01` ait un sens.
 *
 * **`CA-5` écarte deux comptes et non un.** Le déposant et le manager
 * recruteur peuvent être deux personnes — un chargé RH dépose parfois pour un
 * manager —, et approuver un poste qu'on va soi-même pourvoir n'est pas une
 * validation. Les deux sortent de la **désignation** (ils ne reçoivent pas la
 * demande) et de la **décision** (un 403 consigné), et un déclencheur le
 * répète en base.
 *
 * **`CA-4` est une immuabilité conditionnelle** (`HRP-075`, même forme) : un
 * brouillon se corrige librement, ce qui est soumis ne bouge plus. Les
 * exigences de compétence sont couvertes au même titre — un poste approuvé
 * sur trois compétences ne doit pas s'ouvrir sur cinq.
 *
 * **Le budget est une clé absente, pas une valeur nulle** (`CA-7`,
 * `HRP-040`) : un `null` renvoyé tel quel par un formulaire effacerait une
 * fourchette que son auteur n'a jamais vue.
 */
@Injectable()
export class PostesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly workflows: WorkflowService,
    private readonly notifications: NotificationService,
    private readonly hierarchie: HierarchyService,
    private readonly modeles: ModelesPosteService,
    private readonly mobilite: MobiliteService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /** Les noms de la structure active, pour le formulaire et les filtres. */
  async referentiel(): Promise<ReferentielDemandePoste> {
    const [departements, roles] = await Promise.all([
      this.prisma.db.department.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.db.jobRole.findMany({
        where: { status: 'ACTIVE', team: { status: 'ACTIVE' } },
        select: { name: true, team: { select: { departmentId: true } } },
        orderBy: { name: 'asc' },
      }),
    ]);
    return {
      departements: departements.map(({ id, name }) => ({ id, nom: name })),
      roles: roles.map(({ name, team }) => ({ nom: name, departementId: team.departmentId })),
    };
  }

  /**
   * Les demandes qu'on a le droit de lire.
   *
   * **`JobRequest` n'est pas dans `SCOPED_MODELS`**, et c'est la décision de
   * `HRP-081` reprise pour la même raison : un périmètre d'équipe est
   * exactement ce qui **ne contient pas** celui qui le porte
   * (`HierarchyService.equipeDirecte` l'exclut, à dessein), si bien qu'un
   * manager n'aurait pas vu la demande qu'il vient de déposer. La portée
   * aurait répondu 404 sur sa propre demande.
   *
   * La machinerie de portée décide quand même du périmètre — on l'appelle, on
   * ne la réécrit pas —, et la **relation** y ajoute ce qu'un périmètre ne
   * peut structurellement pas contenir : moi, et ce que j'ai déposé pour
   * autrui. Le filtre est dans le `where` : la demande d'un autre n'est pas
   * lue puis refusée, elle n'est pas lue — **404**, jamais une liste vide
   * (`HRP-045`).
   */
  /**
   * La liste de pilotage (`HRP-108`, `POS-LST-001`).
   *
   * **`CA-4` n'a pas une ligne de code à lui** : la population vient de
   * `ouLisible`, celle de la fiche et des gestes (`HRP-092`, `HRP-094`,
   * `HRP-095`, même technique) — un manager obtient son périmètre parce
   * qu'il a emprunté une permission portée sur son équipe, pas parce qu'un
   * `if` l'a reconnu. Les filtres **resserrent, ils n'élargissent jamais**
   * (`HRP-096`) : ils se composent en `AND` avec ce `where`.
   *
   * **Le compteur est celui des filtres** (`CA-2`) : `count` et `findMany`
   * partagent le même `where`, construit une fois — deux `where` écrits
   * séparément auraient fini par décrire deux populations, et le compteur
   * aurait démenti le tableau sous les yeux du lecteur.
   */
  async lister(
    filtres: ListerDemandesPosteInput,
    acteur: ActeurAutorise,
    budgetLisible: boolean,
  ): Promise<Paginated<PostePilotageLigne>> {
    const where = {
      ...(await this.ouLisible(acteur)),
      ...(filtres.statut === undefined ? {} : { status: filtres.statut }),
      ...(filtres.departementId === undefined ? {} : { departmentId: filtres.departementId }),
      ...(filtres.managerRecruteurId === undefined
        ? {}
        : { hiringManagerId: filtres.managerRecruteurId }),
      ...periodeDeCreation(filtres),
    };

    const [total, lignes] = await Promise.all([
      this.prisma.db.jobRequest.count({ where }),
      this.prisma.db.jobRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        select: SELECTION_PILOTAGE,
        ...toSkipTake(filtres),
      }),
    ]);

    const candidatures = await this.candidaturesInternes(lignes.map((ligne) => ligne.id));
    // Une seule horloge pour tout le tableau : relire l'heure par ligne
    // aurait pu faire changer de jour entre la première et la dernière
    // (`HRP-096`, le cadre monté une fois par réponse).
    const maintenant = new Date();

    return {
      items: lignes.map((ligne) =>
        lignePilotageDe(ligne, {
          budgetLisible,
          maintenant,
          candidatures: candidatures.get(ligne.id) ?? 0,
        }),
      ),
      total,
      page: filtres.page,
      pageSize: filtres.pageSize,
    };
  }

  /**
   * Les candidatures internes par poste (`CA-1`), **comptées et jamais
   * stockées** (`HRP-075`, `HRP-109`).
   *
   * La table n'existe pas encore : c'est `HRP-112` qui la créera. Elle est
   * donc **décrite avant d'exister** (`HRP-033`, `HRP-075`, `HRP-087`, même
   * technique), en deux temps plutôt qu'en une requête — PostgreSQL résout
   * le nom d'une table à la planification, si bien qu'un `to_regclass` placé
   * dans la même requête n'aurait rien protégé du tout.
   *
   * Le SQL brut **traverse l'extension d'isolation** : le `tenant_id` est
   * reposé à la main (`HRP-050`, `HRP-099`), et la liste d'identifiants vient
   * d'une requête déjà filtrée par la portée — le comptage ne peut donc pas
   * décrire plus large que le tableau.
   */
  private async candidaturesInternes(postes: readonly string[]): Promise<Map<string, number>> {
    if (postes.length === 0) return new Map();

    const [presente] = await this.prisma.db.$queryRaw<{ existe: boolean }[]>`
      SELECT to_regclass('public.candidature_interne') IS NOT NULL AS existe
    `;
    if (!presente?.existe) return new Map();

    const comptes = await this.prisma.db.$queryRawUnsafe<
      { job_request_id: string; total: bigint }[]
    >(
      `SELECT job_request_id, count(*) AS total
         FROM candidature_interne
        WHERE tenant_id = $1::uuid AND job_request_id = ANY($2::uuid[])
        GROUP BY job_request_id`,
      requireTenantId(),
      postes,
    );

    return new Map(comptes.map((ligne) => [ligne.job_request_id, Number(ligne.total)]));
  }

  /**
   * Le `where` de lecture, **partagé** par la liste, la fiche et les gestes.
   *
   * Un seul fragment pour tous les chemins : deux `where` écrits séparément
   * auraient fini par décrire deux populations, et c'est la plus large qu'on
   * aurait servie sans s'en apercevoir (`HRP-097`, même engagement).
   */
  private async ouLisible(acteur: ActeurAutorise) {
    const accorde = grantedScope(acteur.rights, PERMISSIONS.POSTES_DEMANDE_CONSULTER);
    // La garde l'a déjà exigée ; sans elle, on ne lit rien plutôt que tout.
    if (!accorde) return { id: AUCUNE_LIGNE };
    if (accorde.scope === SCOPES.ENTREPRISE) return {};

    const perimetre = await runWithoutAuthzScope(
      async () => await this.hierarchie.perimetre(accorde.scope, acteur.userId, accorde.scopeRefs),
    );
    const moi = await this.dossierDe(acteur.userId);
    const dossiers = [...new Set([...perimetre, ...(moi === null ? [] : [moi])])];

    return {
      OR: [{ hiringManagerId: { in: dossiers } }, { requestedByUserId: acteur.userId }],
    };
  }

  /** Mon dossier, hors portée : il n'est pas dans mon propre périmètre. */
  private async dossierDe(userId: string): Promise<string | null> {
    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findFirst({
          where: { userId, tenantId: requireTenantId() },
          select: { id: true },
        }),
    );
    return dossier?.id ?? null;
  }

  /**
   * Une demande, avec son circuit et son historique (`CA-2`, `CA-6`).
   *
   * **La portée d'abord, la désignation ensuite.** Un valideur désigné peut
   * être rattaché ailleurs que le manager recruteur — un circuit configuré
   * nomme parfois un directeur, et la population de recours est à l'échelle
   * de l'entreprise : s'en tenir à la portée lui aurait répondu **404** sur
   * la demande que sa propre notification lui demande de traiter. La portée
   * reste la règle, la désignation l'ouverture nommée.
   */
  async lire(
    id: string,
    budgetLisible: boolean,
    acteur: ActeurAutorise,
  ): Promise<DemandePosteFiche> {
    const acteurId = acteur.userId;
    const ligne = await this.prisma.db.jobRequest.findFirst({
      where: { id, ...(await this.ouLisible(acteur)) },
      select: SELECTION_FICHE,
    });

    if (ligne) {
      const etape = await this.etapeAttendue(ligne);
      return ficheDe(ligne, { budgetLisible, etape });
    }

    const horsPerimetre = await this.chargerHorsPortee(id, SELECTION_FICHE);
    const etape = await this.etapeAttendue(horsPerimetre);
    if (acteurId === null || etape === null || !(await this.estDesigne(horsPerimetre, acteurId))) {
      // **404 et non 403** : hors de sa portée et sans désignation, cette
      // demande n'existe pas pour lui (`HRP-011`, `HRP-085`).
      throw ApiException.notFound('demande_poste');
    }

    return ficheDe(horsPerimetre, { budgetLisible, etape });
  }

  // -------------------------------------------------------------------------
  // Écriture — le brouillon
  // -------------------------------------------------------------------------

  /**
   * Ouvre un brouillon, **éventuellement à partir d'un modèle** (`HRP-109`,
   * `CA-1`).
   *
   * La copie est faite **ici, au serveur**, et par la fonction pure que
   * l'écran de `HRP-107` exécute pour son pré-remplissage : une copie faite
   * au seul navigateur aurait laissé un appel direct à l'API inscrire une
   * provenance sans en reprendre le contenu, et deux copies écrites
   * séparément auraient fini par ne pas reporter les mêmes champs
   * (`HRP-082`, même engagement sur le score en direct).
   *
   * **Le modèle cède, la saisie l'emporte** : ce que le corps porte est gardé
   * tel quel, et le modèle ne remplit que ce qui est resté vide — « le
   * manager ajuste ». L'ordre inverse aurait réécrit, au moment d'enregistrer,
   * ce qu'on venait de taper.
   *
   * La **provenance est inscrite, le contenu est détaché** : modifier le
   * modèle ensuite ne touche à rien (`CA-1`).
   */
  async creer(input: CreerDemandePosteInput, acteurId: string | null): Promise<string> {
    const provenance =
      input.modeleId == null ? null : await this.modeles.contenuCopiable(input.modeleId);

    const saisie =
      provenance === null
        ? input
        : appliquerModelePoste(
            {
              intitule: provenance.intitule,
              missions: provenance.missions,
              experienceMinAnnees: provenance.experienceMinAnnees,
              competences: provenance.competences,
            },
            input,
          );

    await this.verifierLaSaisie(saisie, { budgetExige: false });

    const devise = await this.deviseDeLEntreprise();

    const cree = await this.prisma.db.$transaction(async (tx) => {
      const demande = await tx.jobRequest.create({
        data: {
          tenantId: requireTenantId(),
          title: saisie.intitule,
          departmentId: saisie.departementId,
          hiringManagerId: saisie.managerRecruteurId,
          contractType: saisie.typeContrat,
          reason: saisie.motif,
          desiredStartDate: jourOuNull(saisie.dateSouhaitee),
          minExperienceYears: saisie.experienceMinAnnees ?? null,
          missions: saisie.missions ?? null,
          sourceTemplateId: provenance?.modeleId ?? null,
          sourceTemplateVersion: provenance?.version ?? null,
          budgetMin: saisie.budgetMin ?? null,
          budgetMax: saisie.budgetMax ?? null,
          currency: devise,
          requestedByUserId: acteurId,
          skills: {
            create: saisie.competences.map((exigence) => ({
              tenantId: requireTenantId(),
              skillId: exigence.competenceId,
              requirement: exigence.exigence,
              minLevel: exigence.niveauMin,
            })),
          },
        },
        select: { id: true },
      });

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
          resourceId: demande.id,
          actorUserId: acteurId,
          before: null,
          after: {
            intitule: saisie.intitule,
            statut: 'BROUILLON',
            // La provenance est au journal **dès la création** : c'est le seul
            // moment où elle s'écrit, `CA-4` la figeant ensuite.
            modeleId: provenance?.modeleId ?? null,
            modeleVersion: provenance?.version ?? null,
          },
        },
        tx,
      );

      return demande;
    });

    return cree.id;
  }

  /**
   * Réécrit le brouillon **en entier**, exigences comprises (`CA-4`).
   *
   * Jamais un delta (`HRP-024`, `HRP-098`, même engagement) : l'absence d'une
   * compétence aurait été ambiguë — « retirée » ou « pas touchée » — et c'est
   * la lecture indulgente qu'on aurait retenue.
   */
  async modifier(id: string, input: CreerDemandePosteInput, acteur: ActeurAutorise): Promise<void> {
    const acteurId = acteur.userId;
    const demande = await this.charger(id, acteur);
    this.refuserSiFigee(demande.status);
    await this.verifierLaSaisie(input, { budgetExige: false });

    await this.prisma.db.$transaction(async (tx) => {
      await tx.jobRequest.update({
        where: { id },
        data: {
          title: input.intitule,
          departmentId: input.departementId,
          hiringManagerId: input.managerRecruteurId,
          contractType: input.typeContrat,
          reason: input.motif,
          desiredStartDate: jourOuNull(input.dateSouhaitee),
          minExperienceYears: input.experienceMinAnnees ?? null,
          missions: input.missions ?? null,
          budgetMin: input.budgetMin ?? null,
          budgetMax: input.budgetMax ?? null,
        },
      });

      await tx.jobRequestSkill.deleteMany({ where: { jobRequestId: id } });
      for (const exigence of input.competences) {
        await tx.jobRequestSkill.create({
          data: {
            tenantId: requireTenantId(),
            jobRequestId: id,
            skillId: exigence.competenceId,
            requirement: exigence.exigence,
            minLevel: exigence.niveauMin,
          },
        });
      }

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.MODIFIER,
          resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
          resourceId: id,
          actorUserId: acteurId,
          before: { intitule: demande.title },
          after: { intitule: input.intitule },
        },
        tx,
      );
    });
  }

  // -------------------------------------------------------------------------
  // Le circuit
  // -------------------------------------------------------------------------

  /**
   * Soumet la demande au circuit (`CA-2`).
   *
   * **Le budget est exigé ici et non à l'enregistrement** : une demande se
   * construit champ par champ, et la fourchette est précisément ce que le
   * valideur juge — c'est l'arbitrage de `HRP-076`, qui avait déplacé la
   * règle des pondérations de l'enregistrement à la publication.
   *
   * La **version du circuit est figée** sur la demande (`HRP-067`, `CA-5`) :
   * la relire à chaque consultation ferait suivre à une demande de mars le
   * circuit voté en septembre.
   */
  async soumettre(id: string, acteur: ActeurAutorise): Promise<void> {
    const acteurId = acteur.userId;
    const demande = await this.charger(id, acteur);
    this.refuserSiTransitionInterdite(demande.status, 'soumettre');

    if (demande.budgetMin === null || demande.budgetMax === null) {
      throw ApiException.conflict(REFUS_DEMANDE_POSTE.BUDGET_REQUIS, [
        { field: 'budgetMin', rule: REFUS_DEMANDE_POSTE.BUDGET_REQUIS },
      ]);
    }

    const circuit = await this.workflows.enVigueur('POSTES');
    const faits = this.faitsDe(demande);
    const etape = circuit === null ? ETAPE_IMPLICITE : premiereEtape(circuit.etapes, faits);
    // Un circuit enregistré dont aucune étape ne s'applique ne valide rien :
    // on retombe sur l'étape implicite plutôt que de laisser la demande sans
    // destinataire (`HRP-060`, même refus du « non attribué par défaut »).
    const retenue = etape ?? ETAPE_IMPLICITE;

    const resolution = await this.resoudre(retenue, demande);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.jobRequest.update({
        where: { id },
        data: {
          status: 'EN_VALIDATION',
          workflowId: circuit?.id ?? null,
          currentStepPosition: retenue.position,
          submittedAt: new Date(),
        },
      });

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.SOUMETTRE,
          resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
          resourceId: id,
          actorUserId: acteurId,
          before: { statut: demande.status },
          after: { statut: 'EN_VALIDATION', etape: retenue.position },
        },
        tx,
      );
    });

    // Hors transaction : une panne du service de courrier ne doit pas faire
    // perdre la soumission (`HRP-060`).
    await this.prevenirLesValideurs(id, demande.title, resolution);
  }

  /**
   * Approuve ou refuse l'étape en cours (`CA-2`, `CA-3`, `CA-5`).
   *
   * **Un seul chemin d'écriture pour les deux gestes** (`HRP-062`, même
   * engagement) : leurs différences — le statut d'arrivée, l'obligation du
   * motif, la notification — sont des données, pas des méthodes. Deux
   * méthodes auraient fini par ne plus auditer de la même façon.
   */
  async decider(
    id: string,
    decision: 'APPROUVEE' | 'REFUSEE',
    motif: string | null,
    acteur: ActeurAutorise,
  ): Promise<void> {
    const { demande, dansLePerimetre } = await this.chargerPourDecision(id, acteur);
    if (demande.status !== 'EN_VALIDATION') {
      throw ApiException.conflict(REFUS_DEMANDE_POSTE.TRANSITION_INTERDITE, [
        {
          field: 'statut',
          rule: REFUS_DEMANDE_POSTE.TRANSITION_INTERDITE,
          params: { statut: demande.status },
        },
      ]);
    }

    const etapes = await this.etapesDuCircuit(demande);
    const faits = this.faitsDe(demande);
    const position = demande.currentStepPosition ?? ETAPE_IMPLICITE.position;
    const courante = etapes.find((etape) => etape.position === position) ?? ETAPE_IMPLICITE;

    const resolution = await this.resoudre(courante, demande);
    await this.refuserSiPasSonEtape(demande, resolution, acteur.userId, dansLePerimetre);

    const suivante = decision === 'REFUSEE' ? null : prochaineEtape(etapes, faits, position);
    const geste: GesteDemandePoste =
      decision === 'REFUSEE' ? 'refuser' : suivante === null ? 'approuver' : 'approuver_etape';
    const arrivee = this.refuserSiTransitionInterdite(demande.status, geste);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.jobRequestApproval.create({
        data: {
          tenantId: requireTenantId(),
          jobRequestId: id,
          position,
          decision,
          reason: motif,
          decidedByUserId: acteur.userId,
        },
      });

      await tx.jobRequest.update({
        where: { id },
        data: {
          status: arrivee,
          currentStepPosition: arrivee === 'EN_VALIDATION' ? (suivante?.position ?? null) : null,
          ...(arrivee === 'VALIDEE' ? { validatedAt: new Date() } : {}),
        },
      });

      await this.audit.consigner(
        {
          action:
            geste === 'approuver_etape' ? AUDIT_ACTIONS.ETAPE_FRANCHIE : AUDIT_ACTIONS.DECIDER,
          resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
          resourceId: id,
          actorUserId: acteur.userId,
          before: { statut: demande.status, etape: position },
          after: { statut: arrivee, decision },
          reason: motif,
        },
        tx,
      );
    });

    await this.prevenirApresDecision(demande, { arrivee, suivante, motif });
  }

  // -------------------------------------------------------------------------
  // CA-1 — l'ouverture, et la suite
  // -------------------------------------------------------------------------

  /**
   * Ouvre, pourvoit ou clôt une demande (`CA-1`, `RG-POS-01`).
   *
   * **Un seul chemin pour les quatre gestes**, et la table des transitions
   * décide : `RG-POS-01` n'est alors pas un `if` qu'on peut oublier, c'est
   * une case absente de la table.
   */
  async avancer(
    id: string,
    geste: GesteDemandePoste,
    motif: string | null,
    acteur: ActeurAutorise,
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      await this.avancerDans(tx, id, geste, motif, acteur);
    });
  }

  /**
   * Le même geste, **dans une transaction déjà ouverte**.
   *
   * Extrait pour `HRP-114` (`reserverDans` de `HRP-058`, même motif) :
   * publier en externe, c'est franchir ce pas **et** écrire l'offre, et les
   * deux doivent tomber ensemble — un poste passé en « publié » dont
   * l'enregistrement de l'offre échoue serait exactement ce que `RG-POS-03`
   * interdit. Un second chemin d'écriture aurait fini par ne plus verrouiller
   * dans le même ordre ni auditer pareil (`HRP-062`, `HRP-086`).
   */
  async avancerDans(
    tx: ClientTransactionPoste,
    id: string,
    geste: GesteDemandePoste,
    motif: string | null,
    acteur: ActeurAutorise,
  ): Promise<StatutDemandePoste> {
    const acteurId = acteur.userId;
    const demande = await this.charger(id, acteur);
    const arrivee = this.refuserSiTransitionInterdite(demande.status, geste);

    /*
     * `HRP-113`, `CA-1`, `CA-2`, `CA-6` — « interne d'abord ».
     *
     * La politique regardée est **celle du poste** quand il est déjà ouvert,
     * celle d'aujourd'hui sinon : c'est exactement celle qu'on s'apprête à
     * figer, et la relire plus tard aurait changé les règles sous un
     * recrutement en cours (`CA-5`).
     */
    const politique = await this.mobilite.pourUnPoste(demande.mobilityPolicyId);
    const exception =
      geste === 'ouvrir_externe'
        ? this.refuserSiPublicationAnticipee(politique, demande.openedAt, motif)
        : false;

    /*
     * La version **figée à l'ouverture** (`CA-5`). Posée en même temps que
     * `openedAt` et **une seule fois** : passer d'interne à externe prolonge
     * la même ouverture, et la politique ne se renégocie pas en chemin — la
     * base le répète par un déclencheur.
     */
    const politiqueId =
      OUVERTS.has(arrivee) && demande.openedAt === null
        ? await this.mobilite.versionEnVigueurId()
        : null;

    {
      await tx.jobRequest.update({
        where: { id },
        data: {
          status: arrivee,
          // L'ouverture est datée **une fois** : passer d'interne à externe
          // prolonge la même ouverture, il n'y en a pas deux.
          ...(OUVERTS.has(arrivee) && demande.openedAt === null
            ? {
                openedAt: new Date(),
                ...(politiqueId === null ? {} : { mobilityPolicyId: politiqueId }),
              }
            : {}),
          ...(arrivee === 'POURVUE' || arrivee === 'CLOSE' ? { closedAt: new Date() } : {}),
        },
      });

      await this.audit.consigner(
        {
          action: ACTION_PAR_GESTE[geste],
          resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
          resourceId: id,
          actorUserId: acteurId,
          before: { statut: demande.status },
          after: { statut: arrivee },
          reason: motif,
        },
        tx,
      );

      /*
       * `CA-6` — **une entrée propre à l'exception**, en plus de
       * l'ouverture : la chercher parmi les publications ordinaires
       * reviendrait à ne pas l'avoir consignée (`HRP-080`, `HRP-091`). Son
       * `reason` porte la justification, et l'`after` la règle contournée.
       */
      if (exception) {
        await this.audit.consigner(
          {
            action: AUDIT_ACTIONS.PUBLICATION_ANTICIPEE,
            resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
            resourceId: id,
            actorUserId: acteurId,
            before: null,
            after: {
              fenetreInterneJours: politique.fenetreInterneJours,
              clotureLe: fenetreInterneClotureLe(politique, jourIso(demande.openedAt)),
            },
            reason: motif,
          },
          tx,
        );
      }
    }

    return arrivee;
  }

  /**
   * `CA-1`, `CA-2`, `CA-6` — publier en externe pendant la fenêtre interne.
   *
   * Rend `true` quand l'ouverture **est** une exception justifiée, `false`
   * quand la politique ne s'y oppose pas, et lève sinon. La règle elle-même
   * est une fonction pure (`refusPublicationExterne`), partagée avec l'écran
   * pour qu'un bouton offert soit un geste que le serveur accepte
   * (`HRP-070`, `HRP-082`).
   */
  private refuserSiPublicationAnticipee(
    politique: PolitiqueMobiliteInterne,
    ouvertLe: Date | null,
    justification: string | null,
  ): boolean {
    const soumiseALaFenetre =
      !politique.parallelismeAutorise && politique.fenetreInterneJours !== null;
    if (!soumiseALaFenetre) return false;

    const jour = jourIso(ouvertLe) ?? jourIso(new Date()) ?? '';
    const refus = refusPublicationExterne(politique, jourIso(ouvertLe), jour, justification);

    if (refus !== null) {
      // **409 et non 422** (`HRP-061`, `HRP-112`) : la saisie n'est pas en
      // cause, c'est la politique de l'entreprise qui s'y oppose.
      throw ApiException.conflict(refus.regle, [
        { field: 'statut', rule: refus.regle, ...(refus.params ? { params: refus.params } : {}) },
      ]);
    }

    // Pas de refus, mais la fenêtre courait : c'est une exception, elle se
    // trace. Sauf si la fenêtre est close — plus rien à justifier.
    return !fenetreInterneClose(politique, jourIso(ouvertLe), jour);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Le poste tel que le suivi de publication le regarde (`HRP-114`).
   *
   * **Sous la portée**, comme tout le reste : un poste hors périmètre répond
   * 404 et non une liste d'offres vide (`HRP-045`, `HRP-065`). Exposé ici
   * plutôt que recopié dans `PublicationsService`, pour que « quelle demande
   * ai-je le droit de lire » garde un seul auteur (`HRP-108`).
   */
  async pourPublication(
    id: string,
    acteur: ActeurAutorise,
  ): Promise<{ id: string; title: string; status: StatutDemandePoste }> {
    const demande = await this.charger(id, acteur);
    return { id: demande.id, title: demande.title, status: demande.status };
  }

  /** Charge la demande sous la portée : hors périmètre, **404** et non 403. */
  private async charger(id: string, acteur: ActeurAutorise) {
    const demande = await this.prisma.db.jobRequest.findFirst({
      where: { id, ...(await this.ouLisible(acteur)) },
      select: SELECTION_DECISION,
    });
    if (!demande) throw ApiException.notFound('demande_poste');
    return demande;
  }

  /**
   * Charge pour décider, en disant **si la portée l'ouvrait**.
   *
   * Le drapeau n'est pas une commodité : c'est lui qui décide ensuite entre
   * un 403 opposable — « vous la voyez, mais ce n'est pas votre étape » — et
   * un 404 qui ne révèle rien (`HRP-085`, même partage).
   */
  private async chargerPourDecision(id: string, acteur: ActeurAutorise) {
    const sousPortee = await this.prisma.db.jobRequest.findFirst({
      where: { id, ...(await this.ouLisible(acteur)) },
      select: SELECTION_DECISION,
    });
    if (sousPortee) return { demande: sousPortee, dansLePerimetre: true };

    return {
      demande: await this.chargerHorsPortee(id, SELECTION_DECISION),
      dansLePerimetre: false,
    };
  }

  /**
   * La même ligne, hors portée.
   *
   * `await` **à l'intérieur** de `runWithoutAuthzScope` : une promesse Prisma
   * ne s'exécute qu'à sa résolution, et la rendre sans l'attendre repasserait
   * par la portée qu'on croyait avoir quittée (`HRP-092`, piège rencontré).
   */
  private async chargerHorsPortee<S extends object>(id: string, selection: S) {
    const demande = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.jobRequest.findUnique({
          where: { id, tenantId: requireTenantId() },
          select: selection,
        }),
    );
    if (!demande) throw ApiException.notFound('demande_poste');
    return demande;
  }

  /** L'étape en cours désigne-t-elle ce compte ? */
  private async estDesigne(
    demande: {
      status: string;
      currentStepPosition: number | null;
      workflowId: string | null;
      hiringManagerId: string;
      requestedByUserId: string | null;
      hiringManager: { userId: string | null };
    },
    acteurId: string,
  ): Promise<boolean> {
    if (demande.status !== 'EN_VALIDATION') return false;

    const etapes = await this.etapesDuCircuit(demande);
    const position = demande.currentStepPosition ?? ETAPE_IMPLICITE.position;
    const courante = etapes.find((etape) => etape.position === position) ?? ETAPE_IMPLICITE;
    const resolution = await this.resoudre(courante, demande);

    return (
      verdictDecisionPoste({
        acteurUserId: acteurId,
        ecartes: comptesEcartesDeLaDecision({
          demandeurUserId: demande.requestedByUserId,
          managerRecruteurUserId: demande.hiringManager.userId,
        }),
        designes: resolution.userId === null ? [] : [resolution.userId],
        membreDeLaPopulation: resolution.aPrevenir.includes(acteurId),
      }) === 'AUTORISE'
    );
  }

  private refuserSiFigee(statut: StatutDemandePoste): void {
    if (statut === 'BROUILLON') return;
    // **409 et non 422** (`HRP-075`, `HRP-076`, même partage) : la saisie
    // n'est pas en cause, c'est la situation qui s'y oppose.
    throw ApiException.conflict(REFUS_DEMANDE_POSTE.DEMANDE_FIGEE, [
      { field: 'statut', rule: REFUS_DEMANDE_POSTE.DEMANDE_FIGEE, params: { statut } },
    ]);
  }

  private refuserSiTransitionInterdite(
    depuis: StatutDemandePoste,
    geste: GesteDemandePoste,
  ): StatutDemandePoste {
    const arrivee = transitionDemandePoste(depuis, geste);
    if (arrivee !== null) return arrivee;

    /*
     * Deux refus et non un : « ce poste n'est pas validé » se corrige en
     * faisant valider la demande, « cette demande est close » ne se corrige
     * pas du tout. Les confondre aurait envoyé chercher une validation sur
     * un poste déjà pourvu (`HRP-061`, `HRP-064`, même arbitrage).
     */
    const regle = GESTES_OUVERTURE_SET.has(geste)
      ? REFUS_DEMANDE_POSTE.OUVERTURE_SANS_VALIDATION
      : REFUS_DEMANDE_POSTE.TRANSITION_INTERDITE;

    /*
     * Le refus porte **la règle et ses paramètres**, jamais une phrase
     * française (`HRP-007`, `HRP-097`) : « transition refusée » sans dire
     * d'où ni vers quoi oblige à relire la machine à états pour comprendre.
     */
    throw ApiException.conflict(regle, [
      { field: 'statut', rule: regle, params: { statut: depuis, geste } },
    ]);
  }

  /** `CA-5` — qui peut trancher, et pourquoi l'autre ne peut pas. */
  private async refuserSiPasSonEtape(
    demande: {
      id: string;
      requestedByUserId: string | null;
      hiringManager: { userId: string | null };
    },
    resolution: ResolutionEtape,
    acteurId: string,
    dansLePerimetre: boolean,
  ): Promise<void> {
    const ecartes = comptesEcartesDeLaDecision({
      demandeurUserId: demande.requestedByUserId,
      managerRecruteurUserId: demande.hiringManager.userId,
    });

    const verdict = verdictDecisionPoste({
      acteurUserId: acteurId,
      ecartes,
      designes: resolution.userId === null ? [] : [resolution.userId],
      membreDeLaPopulation: resolution.aPrevenir.includes(acteurId),
    });

    if (verdict === 'AUTORISE') return;

    // Hors portée **et** non désigné : la demande n'existe pas pour lui.
    if (!dansLePerimetre) throw ApiException.notFound('demande_poste');

    /*
     * **403 et non 404** : la demande a été lue, elle est dans son périmètre,
     * et un 404 serait un mensonge envers qui la voit à l'écran (`HRP-085`,
     * même partage). La tentative de la partie prenante part au journal
     * d'audit — « a-t-il essayé de valider son propre poste ? » est ce qu'une
     * contestation vient vérifier (`HRP-080`, `HRP-085`).
     */
    const regle =
      verdict === 'PARTIE_PRENANTE'
        ? REFUS_DEMANDE_POSTE.PARTIE_PRENANTE
        : REFUS_DEMANDE_POSTE.PAS_SON_ETAPE;

    if (verdict === 'PARTIE_PRENANTE') {
      /*
       * **Attendue avant le refus**, et non lancée en arrière-plan : un refus
       * qui n'est pas consigné est pire qu'un refus lent, et c'est
       * précisément la trace qu'une contestation vient chercher (`HRP-080`,
       * `HRP-085`). Hors transaction : il n'y en a pas, rien n'a été écrit.
       */
      await this.audit.consigner({
        action: AUDIT_ACTIONS.MODIFICATION_REFUSEE,
        resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
        resourceId: demande.id,
        actorUserId: acteurId,
        before: null,
        after: { regle },
      });
    }

    throw ApiException.forbidden(regle, [{ field: 'acteur', rule: regle }]);
  }

  /** Les faits de la demande, tels qu'une condition d'étape les interroge. */
  private faitsDe(demande: { budgetMax: unknown; contractType: string }): FaitsDemande {
    return {
      budgetMax: demande.budgetMax === null ? undefined : Number(demande.budgetMax),
      typeContrat: demande.contractType,
    };
  }

  private async etapesDuCircuit(demande: { workflowId: string | null }): Promise<EtapeWorkflow[]> {
    if (demande.workflowId === null) return [ETAPE_IMPLICITE];
    const etapes = await this.workflows.etapesDe(demande.workflowId);
    return etapes.length === 0 ? [ETAPE_IMPLICITE] : etapes;
  }

  private async resoudre(
    etape: EtapeWorkflow,
    demande: {
      hiringManagerId: string;
      requestedByUserId: string | null;
      hiringManager: { userId: string | null };
    },
  ): Promise<ResolutionEtape> {
    return this.workflows.resoudreEtape(
      etape,
      demande.hiringManagerId,
      'POSTES',
      comptesEcartesDeLaDecision({
        demandeurUserId: demande.requestedByUserId,
        managerRecruteurUserId: demande.hiringManager.userId,
      }),
    );
  }

  private async etapeAttendue(ligne: {
    status: string;
    currentStepPosition: number | null;
    workflowId: string | null;
    hiringManagerId: string;
    requestedByUserId: string | null;
    hiringManager: { userId: string | null };
  }) {
    if (ligne.status !== 'EN_VALIDATION') return null;

    const etapes = await this.etapesDuCircuit(ligne);
    const position = ligne.currentStepPosition ?? ETAPE_IMPLICITE.position;
    const courante = etapes.find((etape) => etape.position === position) ?? ETAPE_IMPLICITE;
    const resolution = await this.resoudre(courante, ligne);

    return {
      position,
      // Un **libellé de population** et non une liste de noms : qui doit
      // trancher est une information, qui peut trancher en est une autre, et
      // publier les comptes désignés ouvrirait l'annuaire par la bande.
      libelle: resolution.source,
      echeanceLe: null,
    };
  }

  private async verifierLaSaisie(
    input: CreerDemandePosteInput | ModifierDemandePosteInput,
    options: { budgetExige: boolean },
  ): Promise<void> {
    if (!fourchetteCoherente(input.budgetMin ?? null, input.budgetMax ?? null)) {
      throw ApiException.validation([
        { field: 'budgetMax', rule: REFUS_DEMANDE_POSTE.BUDGET_INCOHERENT },
      ]);
    }

    if (options.budgetExige && (input.budgetMin == null || input.budgetMax == null)) {
      throw ApiException.validation([
        { field: 'budgetMin', rule: REFUS_DEMANDE_POSTE.BUDGET_REQUIS },
      ]);
    }

    const vues = new Set<string>();
    for (const exigence of input.competences) {
      if (vues.has(exigence.competenceId)) {
        throw ApiException.validation([
          { field: 'competences', rule: REFUS_DEMANDE_POSTE.COMPETENCE_EN_DOUBLE },
        ]);
      }
      vues.add(exigence.competenceId);
    }
    if (vues.size === 0) return;

    /*
     * Le niveau se lit sur **l'échelle de l'entreprise** (`HRP-105`), que le
     * schéma ne connaît pas : il borne à 10 pour tout le monde. Sans ce
     * contrôle, le déclencheur de `HRP-106` était le premier à refuser un
     * niveau 5 sur une échelle à 4 — en 500, sans dire lequel (même défaut
     * que `HRP-109` avait réparé sur les fiches de poste).
     */
    const entreprise = await this.prisma.db.tenant.findFirst({
      where: { id: requireTenantId() },
      select: { skillLevelMax: true },
    });
    const maximum = entreprise?.skillLevelMax;
    if (maximum !== undefined && input.competences.some((e) => e.niveauMin > maximum)) {
      throw ApiException.validation([
        {
          field: 'competences',
          rule: REFUS_DEMANDE_POSTE.NIVEAU_HORS_ECHELLE,
          params: { maximum },
        },
      ]);
    }
  }

  private async deviseDeLEntreprise(): Promise<string> {
    const entreprise = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.tenant.findUnique({
          where: { id: requireTenantId() },
          select: { currency: true },
        }),
    );
    return entreprise?.currency ?? 'EUR';
  }

  private async prevenirLesValideurs(
    id: string,
    intitule: string,
    resolution: ResolutionEtape,
  ): Promise<void> {
    if (resolution.aPrevenir.length === 0) return;

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.POSTES_DEMANDE_A_VALIDER,
      destinataires: [...resolution.aPrevenir],
      resourceId: id,
      variables: { intitule },
    });
  }

  private async prevenirApresDecision(
    demande: {
      id: string;
      title: string;
      hiringManagerId: string;
      requestedByUserId: string | null;
      hiringManager: { userId: string | null };
    },
    issue: { arrivee: StatutDemandePoste; suivante: EtapeWorkflow | null; motif: string | null },
  ): Promise<void> {
    if (issue.arrivee === 'EN_VALIDATION' && issue.suivante !== null) {
      const resolution = await this.resoudre(issue.suivante, demande);
      await this.prevenirLesValideurs(demande.id, demande.title, resolution);
      return;
    }

    // Vers le **déposant**, à défaut le manager recruteur : c'est lui qui a
    // quelque chose à faire de la réponse (`HRP-064`, même raisonnement).
    const destinataire = demande.requestedByUserId ?? demande.hiringManager.userId;
    if (destinataire === null) return;

    if (issue.arrivee === 'BROUILLON') {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.POSTES_DEMANDE_REFUSEE,
        destinataires: [destinataire],
        resourceId: demande.id,
        variables: { intitule: demande.title, motif: issue.motif ?? '' },
      });
      return;
    }

    if (issue.arrivee === 'VALIDEE') {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.POSTES_DEMANDE_VALIDEE,
        destinataires: [destinataire],
        resourceId: demande.id,
        variables: { intitule: demande.title },
      });
    }
  }
}

/**
 * L'étape qui s'applique quand aucun circuit n'est configuré (`CA-1` de
 * `HRP-067`).
 *
 * « Le manager du manager recruteur », parce que la résolution part du dossier
 * du recruteur et que `RG-CON-04` l'en écarte : la cascade monte d'elle-même
 * au N+1, puis au N+2, puis à la population de recours. Une entreprise n'a
 * donc rien à configurer pour que `RG-POS-01` ait un sens.
 */
const ETAPE_IMPLICITE: EtapeWorkflow = {
  position: 1,
  typeValideur: 'MANAGER',
  valideurRef: null,
  condition: null,
  echeanceJours: null,
};

/** Un identifiant qu'aucune ligne ne porte : « rien », dit en `where`. */
const AUCUNE_LIGNE = '00000000-0000-0000-0000-000000000000';

const GESTES_OUVERTURE_SET = new Set<GesteDemandePoste>(['ouvrir_interne', 'ouvrir_externe']);

const OUVERTS = new Set<StatutDemandePoste>(['OUVERTE_INTERNE', 'OUVERTE_EXTERNE']);

/** Le verbe du journal, par geste. Une table, pas une suite de `if`. */
const ACTION_PAR_GESTE: Readonly<Record<GesteDemandePoste, string>> = {
  soumettre: AUDIT_ACTIONS.SOUMETTRE,
  approuver_etape: AUDIT_ACTIONS.ETAPE_FRANCHIE,
  approuver: AUDIT_ACTIONS.DECIDER,
  refuser: AUDIT_ACTIONS.DECIDER,
  ouvrir_interne: AUDIT_ACTIONS.OUVRIR,
  ouvrir_externe: AUDIT_ACTIONS.OUVRIR,
  pourvoir: AUDIT_ACTIONS.TERMINER,
  clore: AUDIT_ACTIONS.CLOTURER,
};

const SELECTION_LIGNE = {
  id: true,
  title: true,
  status: true,
  contractType: true,
  desiredStartDate: true,
  createdAt: true,
  department: { select: { id: true, name: true } },
  hiringManager: { select: { id: true, firstName: true, lastName: true, userId: true } },
} as const;

/** La ligne de pilotage : les jalons en plus, rien d'autre (`HRP-108`). */
const SELECTION_PILOTAGE = {
  ...SELECTION_LIGNE,
  budgetMin: true,
  budgetMax: true,
  currency: true,
  submittedAt: true,
  validatedAt: true,
  openedAt: true,
  closedAt: true,
} as const;

const SELECTION_FICHE = {
  ...SELECTION_LIGNE,
  budgetMin: true,
  budgetMax: true,
  currency: true,
  reason: true,
  minExperienceYears: true,
  missions: true,
  sourceTemplateId: true,
  sourceTemplateVersion: true,
  workflowId: true,
  currentStepPosition: true,
  hiringManagerId: true,
  requestedByUserId: true,
  updatedAt: true,
  workflow: { select: { id: true, version: true } },
  skills: {
    select: {
      skillId: true,
      requirement: true,
      minLevel: true,
      skill: { select: { label: true } },
    },
  },
  approvals: {
    orderBy: { decidedAt: 'asc' },
    select: {
      position: true,
      decision: true,
      reason: true,
      decidedAt: true,
      decidedBy: { select: { employee: { select: { firstName: true, lastName: true } } } },
    },
  },
} as const;

const SELECTION_DECISION = {
  id: true,
  title: true,
  status: true,
  contractType: true,
  budgetMin: true,
  budgetMax: true,
  workflowId: true,
  currentStepPosition: true,
  hiringManagerId: true,
  requestedByUserId: true,
  openedAt: true,
  mobilityPolicyId: true,
  hiringManager: { select: { userId: true } },
} as const;

function jourOuNull(jour: string | null | undefined): Date | null {
  return jour == null ? null : new Date(`${jour}T00:00:00.000Z`);
}

function jourIso(date: Date | null): string | null {
  return date === null ? null : date.toISOString().slice(0, 10);
}

function nomDe(
  personne: { firstName: string; lastName: string } | null | undefined,
): string | null {
  return personne ? `${personne.firstName} ${personne.lastName}` : null;
}

/** La période de création, **bornes incluses** (`HRP-095`, `HRP-108`). */
function periodeDeCreation(filtres: ListerDemandesPosteInput) {
  if (filtres.creeeDu === undefined && filtres.creeeAu === undefined) return {};
  return {
    createdAt: {
      ...(filtres.creeeDu === undefined
        ? {}
        : { gte: new Date(`${filtres.creeeDu}T00:00:00.000Z`) }),
      // La borne haute est **incluse** : `lt` au lendemain, et non `lte` au
      // jour même, qui aurait écarté tout ce qui a été créé dans la journée.
      ...(filtres.creeeAu === undefined ? {} : { lt: lendemainDe(filtres.creeeAu) }),
    },
  };
}

function lendemainDe(jour: string): Date {
  const date = new Date(`${jour}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

/** Une demande telle que `SELECTION_PILOTAGE` la rend. */
interface LignePilotage extends LigneListe {
  budgetMin: unknown;
  budgetMax: unknown;
  currency: string;
  submittedAt: Date | null;
  validatedAt: Date | null;
  openedAt: Date | null;
  closedAt: Date | null;
}

function lignePilotageDe(
  ligne: LignePilotage,
  contexte: { budgetLisible: boolean; maintenant: Date; candidatures: number },
): PostePilotageLigne {
  const statut = ligne.status as StatutDemandePoste;
  const jalons = {
    creeLe: ligne.createdAt,
    soumiseLe: ligne.submittedAt,
    valideeLe: ligne.validatedAt,
    ouverteLe: ligne.openedAt,
    closeLe: ligne.closedAt,
  };
  const entree = entreeDansLEtat(statut, jalons);

  return {
    ...ligneDe(ligne),
    entreDansLEtatLe: entree.toISOString(),
    ancienneteDansLEtatJours: ancienneteEnJours(entree, contexte.maintenant),
    sansOuvertureSignalee: posteSansOuverture(statut, jalons, contexte.maintenant),
    /*
     * `CA-5` — **un seul délai de recrutement pour tout le produit**, celui
     * de `HRP-109` : de la **soumission** à la clôture. Écart assumé avec la
     * lettre du critère, qui le comptait depuis la validation — deux ancrages
     * auraient fait deux chiffres sous un même nom, et c'est le plus flatteur
     * qu'on aurait cité (`RG-REP-01`, `HRP-095`). Seul un poste **pourvu**
     * compte : une demande close sans recrutement mesurerait le temps qu'il a
     * fallu pour renoncer.
     */
    delaiRecrutementCentiemesDeJour:
      statut === 'POURVUE' ? delaiRecrutementEnCentiemes(ligne.submittedAt, ligne.closedAt) : null,
    candidaturesInternesCount: contexte.candidatures,
    ...(contexte.budgetLisible
      ? {
          budget: {
            min: ligne.budgetMin === null ? null : String(ligne.budgetMin),
            max: ligne.budgetMax === null ? null : String(ligne.budgetMax),
            devise: ligne.currency,
          },
        }
      : {}),
    budgetLisible: contexte.budgetLisible,
  };
}

/** Une demande telle que `SELECTION_LIGNE` la rend. */
interface LigneListe {
  id: string;
  title: string;
  status: string;
  contractType: string;
  desiredStartDate: Date | null;
  createdAt: Date;
  department: { id: string; name: string };
  hiringManager: { id: string; firstName: string; lastName: string };
}

function ligneDe(ligne: LigneListe): DemandePosteLigne {
  return {
    id: ligne.id,
    intitule: ligne.title,
    statut: ligne.status as DemandePosteLigne['statut'],
    typeContrat: ligne.contractType as DemandePosteLigne['typeContrat'],
    dateSouhaitee: jourIso(ligne.desiredStartDate),
    creeLe: ligne.createdAt.toISOString(),
    departement: { id: ligne.department.id, libelle: ligne.department.name },
    managerRecruteur: { id: ligne.hiringManager.id, nom: nomDe(ligne.hiringManager) ?? '' },
  };
}

/**
 * Une demande telle que `SELECTION_FICHE` la rend.
 *
 * Écrite à la main plutôt que dérivée du client Prisma, comme
 * `LigneDemande` (`HRP-060`) : le contrat de la projection se relit alors
 * sans ouvrir le schéma, et une colonne ajoutée ne s'invite pas en silence
 * dans une réponse.
 */
interface LigneFiche extends LigneListe {
  budgetMin: unknown;
  budgetMax: unknown;
  currency: string;
  reason: string;
  minExperienceYears: number | null;
  missions: string | null;
  sourceTemplateId: string | null;
  sourceTemplateVersion: number | null;
  workflowId: string | null;
  currentStepPosition: number | null;
  hiringManagerId: string;
  requestedByUserId: string | null;
  updatedAt: Date;
  workflow: { id: string; version: number } | null;
  skills: readonly {
    skillId: string;
    requirement: string;
    minLevel: number;
    skill: { label: string };
  }[];
  approvals: readonly {
    position: number;
    decision: string;
    reason: string | null;
    decidedAt: Date;
    decidedBy: { employee: { firstName: string; lastName: string } | null } | null;
  }[];
}

function ficheDe(
  ligne: LigneFiche,
  contexte: {
    budgetLisible: boolean;
    etape: DemandePosteFiche['etapeAttendue'];
  },
): DemandePosteFiche {
  const statut = ligne.status as StatutDemandePoste;

  return {
    ...ligneDe(ligne),
    motif: ligne.reason as DemandePosteFiche['motif'],
    experienceMinAnnees: ligne.minExperienceYears,
    missions: ligne.missions,
    /*
     * `CA-1` de `HRP-109` — la provenance se relit **sans jointure** : les
     * deux colonnes voyagent ensemble, un `CHECK` l'impose, et l'intitulé
     * d'aujourd'hui n'y entre pas. Une jointure vivante ferait dire à l'écran
     * qu'un poste de 2026 est né d'une fiche renommée depuis.
     */
    provenance:
      ligne.sourceTemplateId === null || ligne.sourceTemplateVersion === null
        ? null
        : { modeleId: ligne.sourceTemplateId, version: ligne.sourceTemplateVersion },
    statut,
    /*
     * `CA-7` — la clé n'est pas écrite du tout quand le droit manque. Un
     * `budget: null` aurait dit « il n'y en a pas » là où il faut lire « vous
     * ne le voyez pas » (`HRP-040`, même forme).
     */
    ...(contexte.budgetLisible
      ? {
          budget: {
            min: ligne.budgetMin === null ? null : String(ligne.budgetMin),
            max: ligne.budgetMax === null ? null : String(ligne.budgetMax),
            devise: ligne.currency,
          },
        }
      : {}),
    budgetLisible: contexte.budgetLisible,
    competences: ligne.skills.map((exigence) => ({
      competenceId: exigence.skillId,
      libelle: exigence.skill.label,
      exigence: exigence.requirement as ExigencePosteFiche['exigence'],
      niveauMin: exigence.minLevel,
    })),
    circuit:
      ligne.workflow === null ? null : { id: ligne.workflow.id, version: ligne.workflow.version },
    etapeAttendue: contexte.etape,
    historique: ligne.approvals.map((decision) => ({
      position: decision.position,
      decision: decision.decision as DecisionPosteFiche['decision'],
      decideParNom: nomDe(decision.decidedBy?.employee),
      decideLe: decision.decidedAt.toISOString(),
      motif: decision.reason,
    })),
    actions: gestesOfferts(statut),
    majLe: ligne.updatedAt.toISOString(),
  };
}

/**
 * Les gestes offerts depuis cet état, **calculés par le serveur** (`HRP-069`).
 *
 * Une règle rejouée à l'écran serait la première lue et la seconde à décider,
 * et un bouton grisé muet se lit comme une panne. Ils sont dérivés de la table
 * des transitions, jamais écrits une seconde fois.
 */
function gestesOfferts(statut: StatutDemandePoste): GesteDemandePoste[] {
  const gestes: GesteDemandePoste[] = [];
  for (const geste of [
    'soumettre',
    'approuver',
    'refuser',
    'ouvrir_interne',
    'ouvrir_externe',
    'pourvoir',
    'clore',
  ] as const) {
    if (transitionDemandePoste(statut, geste) !== null) gestes.push(geste);
  }
  return gestes;
}
