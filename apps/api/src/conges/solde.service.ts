import { Injectable } from '@nestjs/common';
import {
  REFUS_SOLDE,
  agregerLesMouvements,
  ajustementSoldeSchema,
  dateDArret,
  droitAnnuelDemiJournees,
  moisCouverts,
  periodeAnnuelle,
  periodeMensuelle,
  proratiser,
  regleApplicablePourEmploye,
  type AjustementSoldeInput,
  type MouvementFiche,
  type NatureMouvement,
  type RegleAcquisitionFiche,
  type SoldeConge,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService, type ClientAudit } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { toDetails } from '../common/pipes/zod-validation.pipe';
import { requireTenantId } from '../common/tenant/tenant-context';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Moteur de calcul des soldes de congés (HRP-058, `EXI-CON-02`,
 * `RG-CON-02`).
 *
 * **Le solde est calculé, jamais stocké.** Il est la somme d'une table de
 * mouvements : un compteur incrémenté dérive au premier bug et ne sait pas
 * dire pourquoi il vaut ce qu'il vaut, là où un journal se reconstruit et
 * s'explique — ce que les employés demandent systématiquement.
 *
 * **Le contrôle de solde est transactionnel, pas applicatif** (`CA-3`). Deux
 * demandes simultanées qui tiendraient séparément mais pas ensemble se
 * verraient toutes deux accordées par un « lire puis écrire » ordinaire. Un
 * verrou consultatif par (entreprise, dossier, type) sérialise la seule
 * section qui doit l'être, et rien d'autre : ni les lectures, ni les autres
 * dossiers.
 *
 * **La réservation n'est pas la prise.** `RG-CON-02` distingue les jours
 * retenus par une demande en attente des jours consommés ; approuver solde la
 * réservation par une libération et écrit une prise, dans la même
 * transaction. Une approbation qui se contenterait de « convertir » la ligne
 * réécrirait un mouvement, ce que la table refuse.
 */

/** Le client de transaction, vu par ce service. */
export type ClientSolde = Pick<
  PrismaService['db'],
  'leaveBalanceMovement' | 'leaveType' | 'employee' | 'leaveAccrualRule' | 'journalAudit'
> &
  ClientAudit & {
    $executeRawUnsafe(requete: string, ...parametres: unknown[]): Promise<number>;
  };

/** Ce qu'un mouvement demande pour être écrit. */
export interface EcritureMouvement {
  employeId: string;
  typeCongeId: string;
  nature: NatureMouvement;
  /** Quantité **signée**, en demi-journées. */
  quantiteDemiJournees: number;
  dateEffet: string;
  periode?: string | null;
  demandeId?: string | null;
  motif?: string | null;
  acteurId?: string | null;
}

/** Ce que la réservation demande, et ce qu'elle rend. */
export interface DemandeDeReservation {
  employeId: string;
  typeCongeId: string;
  /** Quantité **positive** demandée, en demi-journées. */
  quantiteDemiJournees: number;
  dateEffet: string;
  demandeId: string;
}

@Injectable()
export class SoldeCongesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /**
   * Les quatre valeurs par type de congé, pour un dossier (`CA-1`).
   *
   * Tous les types **actifs** sont rendus, y compris ceux dont le solde est
   * nul : « je n'ai pas de congé maladie » et « le congé maladie n'existe
   * pas ici » sont deux réponses différentes, et seule la première est vraie.
   */
  async soldes(employeId: string, aujourdhui = jourCourant()): Promise<SoldeConge[]> {
    const dossier = await this.exigerDossier(employeId);
    const arret = dateDArret(dossier.status, jourOuNull(dossier.departureDate), aujourdhui);

    const types = await this.prisma.db.leaveType.findMany({
      where: { status: 'ACTIVE', deductsBalance: true },
      orderBy: { name: 'asc' },
      select: { id: true, code: true, name: true },
    });

    const mouvements = await this.prisma.db.leaveBalanceMovement.findMany({
      where: {
        employeeId: employeId,
        effectiveOn: { lte: new Date(`${arret.arreteAu}T00:00:00.000Z`) },
      },
      select: { leaveTypeId: true, nature: true, quantityHalfDays: true },
    });

    return types.map((type) => {
      const siens = mouvements
        .filter((mouvement) => mouvement.leaveTypeId === type.id)
        .map((mouvement) => ({
          nature: mouvement.nature,
          quantiteDemiJournees: mouvement.quantityHalfDays,
        }));

      return {
        typeCongeId: type.id,
        typeCongeCode: type.code,
        typeCongeLibelle: type.name,
        ...agregerLesMouvements(siens),
        arreteAu: arret.arreteAu,
        fige: arret.fige,
      };
    });
  }

  /**
   * Le détail des mouvements : **l'explication du solde** (`CA-4`).
   *
   * Du plus récent au plus ancien, parce que la question posée est presque
   * toujours « qu'est-ce qui vient de changer ? » et non « comment cela a-t-il
   * commencé ? ».
   */
  async mouvements(
    employeId: string,
    filtre: { typeCongeId?: string | undefined; depuis?: string | undefined } = {},
  ): Promise<MouvementFiche[]> {
    await this.exigerDossier(employeId);

    const lignes = await this.prisma.db.leaveBalanceMovement.findMany({
      where: {
        employeeId: employeId,
        ...(filtre.typeCongeId ? { leaveTypeId: filtre.typeCongeId } : {}),
        ...(filtre.depuis
          ? { effectiveOn: { gte: new Date(`${filtre.depuis}T00:00:00.000Z`) } }
          : {}),
      },
      orderBy: [{ effectiveOn: 'desc' }, { createdAt: 'desc' }],
    });

    return lignes.map(ficheMouvement);
  }

  // -------------------------------------------------------------------------
  // Écriture
  // -------------------------------------------------------------------------

  /**
   * Retient des jours pour une demande en attente (`RG-CON-02`, `CA-3`).
   *
   * **Transactionnel de bout en bout** : le verrou est pris avant la lecture
   * du solde, et il tient jusqu'au `COMMIT`. C'est ce qui fait que deux
   * demandes simultanées ne peuvent pas lire le même disponible et s'y fier
   * toutes les deux. Le refus porte le disponible réel, pour que l'écran le
   * dise plutôt que de renvoyer à un calcul que l'employé ne peut pas faire.
   *
   * Appelé par `HRP-061` au moment de soumettre, jamais par un contrôleur
   * d'ici : ce service ne connaît pas les demandes, il connaît les jours.
   */
  async reserver(demande: DemandeDeReservation, acteurId: string | null = null): Promise<void> {
    await this.prisma.db.$transaction((tx) =>
      this.reserverDans(tx as unknown as ClientSolde, demande, acteurId),
    );
  }

  /**
   * La réservation, **dans une transaction qu'on lui donne**.
   *
   * Séparée de `reserver` pour que la création d'une demande (`HRP-060`) et
   * la retenue de son solde tiennent dans la **même** transaction : créée
   * d'un côté et réservée de l'autre, une demande survivrait à un solde
   * insuffisant, et l'employé verrait une absence enregistrée que rien
   * n'honore. Le verrou consultatif est pris **avant** la lecture du
   * disponible (`CA-3` de `HRP-058`) et tient jusqu'au commit, ce qui
   * sérialise exactement la section qui doit l'être.
   */
  async reserverDans(
    tx: ClientSolde,
    demande: DemandeDeReservation,
    acteurId: string | null = null,
  ): Promise<void> {
    if (demande.quantiteDemiJournees <= 0) {
      throw ApiException.validation([
        { field: 'quantiteDemiJournees', rule: 'quantite-positive-requise' },
      ]);
    }

    const type = await this.exigerType(demande.typeCongeId);
    // Un congé sans solde — sans solde, exceptionnel — ne retient rien : il
    // suit le même circuit de validation, il ne consomme simplement pas.
    if (!type.deductsBalance) return;

    const dossier = await this.exigerDossier(demande.employeId);
    const arret = dateDArret(dossier.status, jourOuNull(dossier.departureDate), jourCourant());
    if (arret.fige) {
      throw ApiException.conflict(`employee ${demande.employeId} has left`, [
        { field: 'employeId', rule: REFUS_SOLDE.SOLDE_FIGE },
      ]);
    }

    await this.verrouiller(tx, demande.employeId, demande.typeCongeId);

    const disponible = await this.disponibleDansLaTransaction(
      tx,
      demande.employeId,
      demande.typeCongeId,
    );

    if (disponible < demande.quantiteDemiJournees) {
      throw ApiException.conflict(
        `insufficient leave balance: ${String(disponible)} half-days available`,
        [
          {
            field: 'quantiteDemiJournees',
            rule: REFUS_SOLDE.SOLDE_INSUFFISANT,
            params: {
              disponibleDemiJournees: disponible,
              demandeDemiJournees: demande.quantiteDemiJournees,
            },
          },
        ],
      );
    }

    await this.ecrire(tx, {
      employeId: demande.employeId,
      typeCongeId: demande.typeCongeId,
      nature: 'RESERVATION',
      quantiteDemiJournees: -demande.quantiteDemiJournees,
      dateEffet: demande.dateEffet,
      demandeId: demande.demandeId,
      acteurId,
    });
  }

  /**
   * Rend les jours d'une réservation : refus, annulation (`CA-2`).
   *
   * La quantité est **relue depuis les mouvements de la demande** et non
   * reçue en paramètre : un appelant qui se tromperait de quantité créerait
   * du solde, et le seul fait qui ne se discute pas est ce qui a été retenu.
   */
  async liberer(demandeId: string, acteurId: string | null = null): Promise<number> {
    return this.prisma.db.$transaction((tx) =>
      this.libererDans(tx as unknown as ClientSolde, demandeId, acteurId),
    );
  }

  /**
   * La même libération, **dans la transaction de l'appelant**.
   *
   * Extrait pour `HRP-062` : le refus d'une demande change son statut *et*
   * rend ses jours. Les deux dans deux transactions, une panne entre les
   * deux laisserait une demande refusée dont les jours restent retenus —
   * l'employé perdrait du solde sans rien avoir obtenu.
   */
  async libererDans(
    tx: ClientSolde,
    demandeId: string,
    acteurId: string | null = null,
  ): Promise<number> {
    const retenu = await this.resteReserve(tx, demandeId);
    if (retenu === null || retenu.quantite <= 0) return 0;

    await this.verrouiller(tx, retenu.employeId, retenu.typeCongeId);
    await this.ecrire(tx, {
      employeId: retenu.employeId,
      typeCongeId: retenu.typeCongeId,
      nature: 'LIBERATION',
      quantiteDemiJournees: retenu.quantite,
      dateEffet: jourCourant(),
      demandeId,
      acteurId,
    });

    return retenu.quantite;
  }

  /**
   * Transforme une réservation en jours consommés : la demande est approuvée.
   *
   * Deux mouvements et non un : la libération solde l'attente, la prise
   * consomme. Réécrire la réservation en prise serait plus court et
   * effacerait la trace de ce qui a été retenu, quand et par qui — c'est
   * précisément ce que la table en ajout seul interdit.
   */
  async consommer(demandeId: string, acteurId: string | null = null): Promise<number> {
    return this.prisma.db.$transaction((tx) =>
      this.consommerDans(tx as unknown as ClientSolde, demandeId, acteurId),
    );
  }

  /**
   * Rend **tout ce qui est encore retenu** pour une demande, quel que soit
   * le stade où elle en était (`HRP-062`, `CA-2` et `CA-7`).
   *
   * `libererDans` ne défait qu'une *réservation* : après une validation, il
   * ne reste plus rien à libérer et une annulation ne rendrait rien. Ici la
   * quantité est la **somme des mouvements de la demande, changée de
   * signe** — ce qui vaut pour une demande en attente (une réservation) comme
   * pour une demande validée (une prise), et ce qui rend l'appel idempotent :
   * une demande déjà soldée a une somme nulle, et rien n'est écrit.
   *
   * Comme ailleurs, la quantité est **relue depuis les mouvements** et jamais
   * reçue en paramètre : un appelant qui se tromperait créerait du solde.
   *
   * `plafond` ne déroge pas à cette règle, il la **borne** (`HRP-064`,
   * `CA-6`) : une absence annulée en cours de route ne rend que ses jours non
   * écoulés, et c'est l'appelant qui sait les compter — le détail jour par
   * jour du décompte est à lui. Ce qu'il ne peut pas savoir, et ce que ce
   * service ne lui laisse pas décider, c'est combien est encore retenu. D'où
   * le minimum des deux : un plafond trop large ne crée rien.
   */
  async restituerDans(
    tx: ClientSolde,
    demandeId: string,
    acteurId: string | null = null,
    plafond: number | null = null,
  ): Promise<number> {
    const lignes = await tx.leaveBalanceMovement.findMany({
      where: { requestId: demandeId },
      select: { employeeId: true, leaveTypeId: true, quantityHalfDays: true },
    });

    const premiere = lignes[0];
    if (!premiere) return 0;

    const retenu = -lignes.reduce((total, ligne) => total + ligne.quantityHalfDays, 0);
    const aRendre = plafond === null ? retenu : Math.min(retenu, Math.max(plafond, 0));
    if (aRendre <= 0) return 0;

    await this.verrouiller(tx, premiere.employeeId, premiere.leaveTypeId);
    await this.ecrire(tx, {
      employeId: premiere.employeeId,
      typeCongeId: premiere.leaveTypeId,
      nature: 'LIBERATION',
      quantiteDemiJournees: aRendre,
      dateEffet: jourCourant(),
      demandeId,
      acteurId,
    });

    return aRendre;
  }

  /** La même consommation, **dans la transaction de l'appelant** (`HRP-062`). */
  async consommerDans(
    tx: ClientSolde,
    demandeId: string,
    acteurId: string | null = null,
  ): Promise<number> {
    const retenu = await this.resteReserve(tx, demandeId);
    if (retenu === null || retenu.quantite <= 0) return 0;

    await this.verrouiller(tx, retenu.employeId, retenu.typeCongeId);

    await this.ecrire(tx, {
      employeId: retenu.employeId,
      typeCongeId: retenu.typeCongeId,
      nature: 'LIBERATION',
      quantiteDemiJournees: retenu.quantite,
      dateEffet: jourCourant(),
      demandeId,
      acteurId,
    });
    await this.ecrire(tx, {
      employeId: retenu.employeId,
      typeCongeId: retenu.typeCongeId,
      nature: 'PRISE',
      quantiteDemiJournees: -retenu.quantite,
      dateEffet: jourCourant(),
      demandeId,
      acteurId,
    });

    return retenu.quantite;
  }

  /**
   * Correction manuelle, **motivée et auditée**.
   *
   * Le seul mouvement qu'une personne décide seule. Il part donc au journal
   * d'audit avec son motif : six mois plus tard, « pourquoi ce salarié
   * a-t-il quatre jours de plus ? » doit trouver une réponse.
   */
  async ajuster(employeId: string, saisie: unknown, acteurId: string | null): Promise<SoldeConge> {
    const input = this.valider<AjustementSoldeInput>(ajustementSoldeSchema, saisie);
    await this.exigerDossier(employeId);
    await this.exigerType(input.typeCongeId);

    const dateEffet = input.dateEffet ?? jourCourant();

    await this.prisma.db.$transaction(async (tx) => {
      await this.verrouiller(tx, employeId, input.typeCongeId);
      const mouvement = await this.ecrire(tx, {
        employeId,
        typeCongeId: input.typeCongeId,
        nature: 'AJUSTEMENT',
        quantiteDemiJournees: input.quantiteDemiJournees,
        dateEffet,
        motif: input.motif,
        acteurId,
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.SOLDE_CONGE,
          resourceId: mouvement.id,
          action: AUDIT_ACTIONS.AJUSTER,
          before: null,
          after: {
            employeId,
            typeCongeId: input.typeCongeId,
            quantiteDemiJournees: input.quantiteDemiJournees,
            dateEffet,
            motif: input.motif,
          } as Valeurs,
        },
        tx,
      );
    });

    const soldes = await this.soldes(employeId);
    return soldes.find((solde) => solde.typeCongeId === input.typeCongeId)!;
  }

  // -------------------------------------------------------------------------
  // Tâches — acquisition, report
  // -------------------------------------------------------------------------

  /**
   * Acquiert les droits d'une période, pour toute l'entreprise (`CA-5`).
   *
   * **Idempotente par la base** : la clé unique `(dossier, type, nature,
   * période)` fait qu'une seconde exécution n'ajoute rien, et qu'un arrêt de
   * trois jours se rattrape en une passe. Aucun drapeau à tenir, donc aucun
   * drapeau à oublier de poser.
   *
   * Les règles **mensuelles** acquièrent chaque mois ; les règles annuelles —
   * forfait et ancienneté — acquièrent une fois l'an, **proratisées** sur les
   * mois de présence (`CA-7`). Les dossiers partis sont exclus : leur solde
   * est figé (`CA-8`).
   */
  async acquerir(aujourdhui = jourCourant()): Promise<number> {
    const annee = Number(aujourdhui.slice(0, 4));

    const dossiers = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findMany({
        where: { status: { not: 'LEFT' } },
        select: {
          id: true,
          hireDate: true,
          departureDate: true,
          siteId: true,
          departmentId: true,
          gradeId: true,
        },
      }),
    );
    if (dossiers.length === 0) return 0;

    const types = await this.prisma.db.leaveType.findMany({
      where: { status: 'ACTIVE', deductsBalance: true },
      select: { id: true },
    });
    if (types.length === 0) return 0;

    const regles = await runWithoutAuthzScope(async () =>
      this.prisma.db.leaveAccrualRule.findMany({
        where: { leaveTypeId: { in: types.map((type) => type.id) } },
      }),
    );

    let ecrits = 0;

    for (const type of types) {
      const siennes = regles.filter((regle) => regle.leaveTypeId === type.id).map(ficheRegle);
      if (siennes.length === 0) continue;

      for (const dossier of dossiers) {
        const applicable = regleApplicablePourEmploye(
          siennes,
          {
            siteId: dossier.siteId,
            departementId: dossier.departmentId,
            gradeId: dossier.gradeId,
          },
          aujourdhui,
        );
        if (applicable === null) continue;

        const embauche = jourIso(dossier.hireDate);
        const mensuel = applicable.mode === 'MENSUEL';

        // Rien ne s'acquiert avant l'arrivée : une tâche qui rattrape des
        // mois passés ne doit pas créditer un dossier qui n'existait pas.
        if (
          mensuel
            ? embauche.slice(0, 7) > periodeMensuelle(aujourdhui)
            : embauche.slice(0, 4) > String(annee)
        ) {
          continue;
        }

        const quantite = mensuel
          ? applicable.valeurDemiJournees
          : proratiser(
              droitAnnuelDemiJournees(applicable, {
                dateEmbauche: embauche,
                ala: aujourdhui,
              }),
              moisCouverts(annee, embauche, jourOuNull(dossier.departureDate)),
            );
        if (quantite <= 0) continue;

        const ecrit = await this.acquisitionUnique(
          dossier.id,
          type.id,
          quantite,
          aujourdhui,
          mensuel ? periodeMensuelle(aujourdhui) : periodeAnnuelle(aujourdhui),
        );
        if (ecrit) ecrits += 1;
      }
    }

    return ecrits;
  }

  /**
   * Solde l'année : ce qui dépasse le plafond de report est **perdu**, et le
   * mouvement le consigne (`CA-6`).
   *
   * Le report lui-même n'a pas de mouvement, et ce n'est pas un oubli : le
   * solde est un cumul, donc ce qui n'est pas perdu **est** reporté. Écrire
   * une ligne « report » en plus doublerait le reliquat, à moins de clore
   * l'année par une ligne négative — deux écritures pour dire ce que leur
   * somme dit déjà. Ce qui mérite une ligne, c'est la perte : elle seule
   * n'est pas déductible de ce qui précède.
   */
  async cloturerLAnnee(annee: number): Promise<number> {
    const dernierJour = `${String(annee)}-12-31`;
    const periode = String(annee);

    const types = await this.prisma.db.leaveType.findMany({
      where: { deductsBalance: true },
      select: { id: true, carryOver: true, carryOverCapHalfDays: true },
    });

    const dossiers = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findMany({
        where: { status: { not: 'LEFT' } },
        select: { id: true },
      }),
    );

    let pertes = 0;

    for (const type of types) {
      for (const dossier of dossiers) {
        const disponible = await this.disponibleDansLaTransaction(
          this.prisma.db as unknown as ClientSolde,
          dossier.id,
          type.id,
          dernierJour,
        );
        if (disponible <= 0) continue;

        // Type non reportable : tout le reliquat est perdu. Reportable avec
        // plafond : seul l'excédent l'est. Reportable sans plafond : rien.
        const conserve = type.carryOver ? (type.carryOverCapHalfDays ?? disponible) : 0;
        const perdu = disponible - Math.min(disponible, conserve);
        if (perdu <= 0) continue;

        const ecrit = await this.perteUnique(dossier.id, type.id, perdu, dernierJour, periode);
        if (ecrit) pertes += 1;
      }
    }

    return pertes;
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Le verrou qui rend `CA-3` tenable.
   *
   * Consultatif et porté par la **transaction** : il ne verrouille aucune
   * ligne — il n'y a rien à verrouiller, le conflit porte sur des lignes qui
   * n'existent pas encore — et il se relâche au `COMMIT` comme au
   * `ROLLBACK`. Clé par (entreprise, dossier, type) : deux employés ne
   * s'attendent jamais, pas plus que deux types de congés du même employé.
   */
  private async verrouiller(
    tx: ClientSolde,
    employeId: string,
    typeCongeId: string,
  ): Promise<void> {
    await tx.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtextextended('hrp:solde:' || $1::text || ':' || $2::text || ':' || $3::text, 0))`,
      requireTenantId(),
      employeId,
      typeCongeId,
    );
  }

  /** Le disponible, lu **dans la transaction** qui va écrire. */
  private async disponibleDansLaTransaction(
    tx: ClientSolde,
    employeId: string,
    typeCongeId: string,
    jusquA?: string,
  ): Promise<number> {
    const mouvements = await tx.leaveBalanceMovement.findMany({
      where: {
        employeeId: employeId,
        leaveTypeId: typeCongeId,
        ...(jusquA ? { effectiveOn: { lte: new Date(`${jusquA}T00:00:00.000Z`) } } : {}),
      },
      select: { nature: true, quantityHalfDays: true },
    });

    return agregerLesMouvements(
      mouvements.map((mouvement) => ({
        nature: mouvement.nature,
        quantiteDemiJournees: mouvement.quantityHalfDays,
      })),
    ).disponibleDemiJournees;
  }

  /** Ce qui reste retenu pour une demande : réservé moins déjà libéré. */
  private async resteReserve(
    tx: ClientSolde,
    demandeId: string,
  ): Promise<{ employeId: string; typeCongeId: string; quantite: number } | null> {
    const lignes = await tx.leaveBalanceMovement.findMany({
      where: { requestId: demandeId, nature: { in: ['RESERVATION', 'LIBERATION'] } },
      select: {
        employeeId: true,
        leaveTypeId: true,
        quantityHalfDays: true,
      },
    });
    const premiere = lignes[0];
    if (premiere === undefined) return null;

    const reste = lignes.reduce((total, ligne) => total + ligne.quantityHalfDays, 0);

    return {
      employeId: premiere.employeeId,
      typeCongeId: premiere.leaveTypeId,
      quantite: -reste,
    };
  }

  /** Écrit un mouvement. Le signe est déjà celui que la nature impose. */
  private async ecrire(tx: ClientSolde, ecriture: EcritureMouvement): Promise<{ id: string }> {
    return tx.leaveBalanceMovement.create({
      data: {
        tenantId: requireTenantId(),
        employeeId: ecriture.employeId,
        leaveTypeId: ecriture.typeCongeId,
        nature: ecriture.nature,
        quantityHalfDays: ecriture.quantiteDemiJournees,
        effectiveOn: new Date(`${ecriture.dateEffet}T00:00:00.000Z`),
        period: ecriture.periode ?? null,
        requestId: ecriture.demandeId ?? null,
        motif: ecriture.motif ?? null,
        actorUserId: ecriture.acteurId ?? null,
      },
      select: { id: true },
    });
  }

  /**
   * Écrit l'acquisition de la période, ou ne fait rien si elle existe déjà.
   *
   * L'unicité est **attrapée** plutôt que vérifiée avant : deux exécutions
   * simultanées liraient toutes deux « rien d'écrit » et doubleraient le
   * droit. C'est la base qui tranche (`HRP-046`).
   */
  private async acquisitionUnique(
    employeId: string,
    typeCongeId: string,
    quantite: number,
    dateEffet: string,
    periode: string,
  ): Promise<boolean> {
    return this.ecrireUnique({
      employeId,
      typeCongeId,
      nature: 'ACQUISITION',
      quantiteDemiJournees: quantite,
      dateEffet,
      periode,
    });
  }

  private async perteUnique(
    employeId: string,
    typeCongeId: string,
    quantite: number,
    dateEffet: string,
    periode: string,
  ): Promise<boolean> {
    return this.ecrireUnique({
      employeId,
      typeCongeId,
      nature: 'PERTE',
      quantiteDemiJournees: -quantite,
      dateEffet,
      periode,
    });
  }

  private async ecrireUnique(ecriture: EcritureMouvement): Promise<boolean> {
    try {
      await this.ecrire(this.prisma.db as unknown as ClientSolde, ecriture);
      return true;
    } catch (erreur) {
      if (estViolationDUnicite(erreur)) return false;
      throw erreur;
    }
  }

  /** Le dossier, ou 404 : hors entreprise ou hors portée, il n'existe pas. */
  private async exigerDossier(
    employeId: string,
  ): Promise<{ status: string; departureDate: Date | null }> {
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: { status: true, departureDate: true },
    });
    if (!dossier) throw ApiException.notFound('employe');
    return dossier;
  }

  private async exigerType(typeCongeId: string): Promise<{ deductsBalance: boolean }> {
    const type = await this.prisma.db.leaveType.findFirst({
      where: { id: typeCongeId },
      select: { deductsBalance: true },
    });
    if (!type) throw ApiException.notFound('leave type');
    return type;
  }

  private valider<T>(schema: { safeParse(valeur: unknown): SafeParse<T> }, saisie: unknown): T {
    const resultat = schema.safeParse(saisie);
    if (!resultat.success) throw ApiException.validation(toDetails(resultat.error));
    return resultat.data;
  }
}

/** Ce que `safeParse` rend, réduit à ce que ce fichier en lit. */
type SafeParse<T> =
  { success: true; data: T } | { success: false; error: Parameters<typeof toDetails>[0] };

const UNICITE_VIOLEE = 'P2002';

function estViolationDUnicite(erreur: unknown): boolean {
  return (
    typeof erreur === 'object' &&
    erreur !== null &&
    (erreur as { code?: unknown }).code === UNICITE_VIOLEE
  );
}

function ficheMouvement(ligne: {
  id: string;
  leaveTypeId: string;
  nature: NatureMouvement;
  quantityHalfDays: number;
  effectiveOn: Date;
  period: string | null;
  motif: string | null;
  requestId: string | null;
  actorUserId: string | null;
  createdAt: Date;
}): MouvementFiche {
  return {
    id: ligne.id,
    typeCongeId: ligne.leaveTypeId,
    nature: ligne.nature,
    quantiteDemiJournees: ligne.quantityHalfDays,
    dateEffet: jourIso(ligne.effectiveOn),
    periode: ligne.period,
    motif: ligne.motif,
    demandeId: ligne.requestId,
    acteurId: ligne.actorUserId,
    creeLe: ligne.createdAt.toISOString(),
  };
}

function ficheRegle(ligne: {
  id: string;
  leaveTypeId: string;
  target: RegleAcquisitionFiche['cible'];
  targetId: string | null;
  mode: RegleAcquisitionFiche['mode'];
  valueHalfDays: number;
  seniorityScale: unknown;
  version: number;
  effectiveFrom: Date;
}): RegleAcquisitionFiche {
  return {
    id: ligne.id,
    typeCongeId: ligne.leaveTypeId,
    cible: ligne.target,
    cibleId: ligne.targetId,
    mode: ligne.mode,
    valeurDemiJournees: ligne.valueHalfDays,
    bareme: Array.isArray(ligne.seniorityScale)
      ? (ligne.seniorityScale as RegleAcquisitionFiche['bareme'])
      : [],
    version: ligne.version,
    dateEffet: jourIso(ligne.effectiveFrom),
  };
}

function jourIso(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function jourOuNull(valeur: Date | null): string | null {
  return valeur === null ? null : jourIso(valeur);
}

/** Le jour courant, en UTC : une date civile est un jour, pas un instant. */
export function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Verrou consultatif sur un **dossier**, tous types de congé confondus.
 *
 * Plus large que celui des soldes, à dessein : `RG-CON-01` interdit le
 * chevauchement quel que soit le type, et un verrou par couple (dossier,
 * type) laisserait passer deux demandes simultanées sur deux types
 * différents aux mêmes dates (`HRP-061`, CA-5).
 *
 * Il se prend **avant** celui des soldes, toujours dans cet ordre : deux
 * verrous pris dans le même ordre par tous les appelants ne s'interbloquent
 * pas.
 */
export async function verrouillerLeDossier(tx: ClientSolde, employeId: string): Promise<void> {
  await tx.$executeRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtextextended('hrp:demande:' || $1::text || ':' || $2::text, 0))`,
    requireTenantId(),
    employeId,
  );
}
