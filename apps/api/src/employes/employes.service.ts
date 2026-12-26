import { Injectable } from '@nestjs/common';
import {
  REFUS_EMPLOYE,
  naissanceCoherente,
  type EtatStructurel,
  type Genre,
  type RegimeHoraire,
  creerEmployeSchema,
  modifierEmployeSchema,
  STATUT_INITIAL,
  STATUT_TERMINAL,
  compteDansLEffectif,
  transitionAutorisee,
  transitionsDepuis,
  type ChangerStatutEmployeInput,
  type CreerEmployeInput,
  type EmployeFiche,
  type EmployeQuery,
  type EmployeStatut,
  type CollaborateurSansManager,
  type CompteLie,
  type EmployeAvecCompte,
  type EffetInput,
  type ManagerAffiche,
  type ModifierEmployeInput,
  type SalaireFiche,
  type ValeurChamp,
  schemaValeursChamps,
  type TypeChecklist,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService, type ClientAudit } from '../common/audit/audit.service';
import { annoncerCode, attribuerCode } from '../common/codes';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { requireTenantId } from '../common/tenant/tenant-context';
import { AbonnementService } from '../console/abonnement.service';
import { toDetails } from '../common/pipes/zod-validation.pipe';
import { verifierBoucleManager, verrouillerLaHierarchie, type ClientSql } from './manager-boucle';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { ChampsService } from '../organisation/champs.service';
import { ChecklistService } from './checklist.service';
import {
  EvenementsDossierService,
  type ClientTransactionDossier,
  type SuiteDeDossier,
} from './evenements';
import {
  HistoriqueService,
  jourDe,
  type ChangementAConsigner,
  type ClientHistorique,
} from './historique.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Le dossier employé (HRP-036).
 *
 * Entité centrale : congés, évaluations, primes et organigramme s'y adossent.
 * Ce service porte les règles de `RG-EMP-01` pour qu'elles ne dépendent
 * d'aucun écran — l'import CSV (`HRP-047`) et l'assistant de création
 * (`HRP-048`) écriront les mêmes lignes sans repasser par un formulaire. Les
 * écrans, eux, sont `HRP-039` et `HRP-040`.
 *
 * Quatre règles tiennent le reste :
 *
 *  • **le statut n'avance jamais à reculons** (`CA-2`), et la réembauche est
 *    un nouveau dossier relié au précédent, pas un retour en arrière ;
 *  • **un rattachement archivé est refusé** (`CA-5`) — une entité archivée
 *    n'est plus proposée à la saisie, et l'accepter par l'API ferait de
 *    l'archivage une décoration d'écran ;
 *  • **le salaire se lit à part**, sous `employes.salaire.consulter` : il
 *    n'est jamais rendu avec la fiche, même au détenteur du droit, parce que
 *    c'est en le rendant « par défaut à ceux qui peuvent » qu'il finit dans
 *    un export écrit pour autre chose ;
 *  • **un départ ne supprime rien** : le dossier reste, il disparaît
 *    seulement de l'annuaire par défaut (`CA-3`).
 *
 * L'isolation tenant n'apparaît nulle part, et c'est voulu : l'extension
 * Prisma (`HRP-011`) pose le `tenant_id` sur chaque requête, et la portée
 * d'autorisation est posée par `SCOPED_MODELS` — **aucun filtre n'est écrit
 * ici**, ni par entreprise ni par périmètre.
 */

/** Ce que `safeParse` rend, réduit à ce que ce fichier en lit. */
type SafeParse<T> =
  { success: true; data: T } | { success: false; error: Parameters<typeof toDetails>[0] };

/** Le client de transaction, vu par ce service. */
export type ClientEmploye = Pick<
  PrismaService['db'],
  'employee' | 'employeeSalary' | 'journalAudit'
> &
  ClientAudit;

/**
 * Le client de la transaction de modification, tel qu'un appelant peut y
 * écrire avant elle — l'approbation à quatre yeux, qui doit tomber avec
 * l'application du changement ou pas du tout.
 */
export type TransactionModification = Pick<
  PrismaService['db'],
  'employee' | 'employeeChangeRequest' | 'journalAudit'
> &
  ClientAudit;

/** Code d'erreur PostgreSQL d'une violation d'unicité, remonté par Prisma. */
const UNICITE_VIOLEE = 'P2002';

/**
 * Index violé par un doublon, sous la forme que Prisma lui donne.
 *
 * Elle varie : `meta.target` — liste de colonnes ou nom d'index — sans
 * adaptateur de pilote, et `meta.driverAdapterError.cause.constraint.index`
 * avec, ce qui est notre cas (`@prisma/adapter-pg`). Les deux formes portent
 * le nom de la colonne fautive ; on les ramène à une chaîne plutôt que de
 * parier sur l'une, parce qu'un changement d'adaptateur ne doit pas rendre
 * *tous* les doublons « matricule en double ».
 */
function cibleDuDoublon(erreur: unknown): string {
  const meta = (erreur as { meta?: Record<string, unknown> }).meta ?? {};

  const cible = meta['target'];
  if (Array.isArray(cible)) return cible.join(',');
  if (typeof cible === 'string') return cible;

  const cause = (meta['driverAdapterError'] as { cause?: { constraint?: { index?: unknown } } })
    ?.cause;
  const index = cause?.constraint?.index;
  return typeof index === 'string' ? index : '';
}

function estViolationDUnicite(erreur: unknown): boolean {
  return (
    typeof erreur === 'object' &&
    erreur !== null &&
    (erreur as { code?: unknown }).code === UNICITE_VIOLEE
  );
}

/**
 * Réduit l'avant et l'après aux **seuls champs qui ont changé**.
 *
 * Le journal d'audit répond à « qu'est-ce qui a changé sur ce dossier, et
 * quand ? ». Y recopier les trente champs de la fiche à chaque correction de
 * libellé noierait la réponse : il faudrait comparer deux objets à l'œil pour
 * retrouver la ligne qui a bougé. La fiche entière reste disponible — c'est la
 * ligne en base.
 */
function difference(avant: Valeurs, apres: Valeurs): { avant: Valeurs; apres: Valeurs } {
  const avantRetenu: Record<string, unknown> = {};
  const apresRetenu: Record<string, unknown> = {};

  for (const cle of Object.keys(apres)) {
    if (JSON.stringify(avant[cle]) === JSON.stringify(apres[cle])) continue;
    avantRetenu[cle] = avant[cle] ?? null;
    apresRetenu[cle] = apres[cle] ?? null;
  }

  return { avant: avantRetenu as Valeurs, apres: apresRetenu as Valeurs };
}

/** `Date` de Prisma → date civile. Le contrat transporte `2026-03-01`. */
function dateCivile(valeur: Date | null): string | null {
  return valeur === null ? null : valeur.toISOString().slice(0, 10);
}

/** Date civile → `Date` à minuit UTC, que PostgreSQL stocke en `date`. */
function versDate(valeur: string): Date {
  return new Date(`${valeur}T00:00:00.000Z`);
}

const logger = createLogger('employes');

@Injectable()
export class EmployesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly abonnement: AbonnementService,
    private readonly champs: ChampsService,
    private readonly historique: HistoriqueService,
    private readonly checklists: ChecklistService,
    private readonly evenements: EvenementsDossierService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /**
   * Annuaire. Les **partis sont masqués par défaut** (`CA-3`).
   *
   * Un annuaire qui propose des personnes sorties fait écrire des courriels à
   * des adresses fermées et assigner des tâches à qui n'est plus là. Les
   * retrouver reste possible — un dossier ne se supprime pas — mais sur
   * demande explicite.
   */
  async lister(query: EmployeQuery = {}): Promise<EmployeFiche[]> {
    const lignes = await this.prisma.db.employee.findMany({
      where: {
        ...(query.inclurePartis === true ? {} : { status: { not: STATUT_TERMINAL } }),
        ...(query.departementId !== undefined ? { departmentId: query.departementId } : {}),
        ...(query.siteId !== undefined ? { siteId: query.siteId } : {}),
        ...(query.managerId !== undefined ? { managerId: query.managerId } : {}),
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    return lignes.map(fiche);
  }

  /** Un dossier, ou 404 — hors entreprise ou hors portée, il n'existe pas. */
  async lire(id: string): Promise<EmployeFiche> {
    return fiche(await this.exiger(id));
  }

  /**
   * Collaborateurs directs d'un dossier — onglet « Équipe » (`HRP-040`).
   *
   * Les partis en sont écartés : une équipe est faite de gens qui y sont
   * encore, et les retrouver reste possible par l'annuaire.
   */
  async equipe(id: string): Promise<EmployeFiche[]> {
    await this.exiger(id);
    return this.lister({ managerId: id });
  }

  /**
   * Le manager tel que l'en-tête l'affiche (`CA-1`, `CA-5`).
   *
   * Le nom est lu **hors portée d'autorisation**, et c'est délibéré : `CA-1`
   * exige le manager dans l'en-tête, et un manager n'appartient jamais à sa
   * propre équipe directe — le lire sous la portée de l'appelant rendrait la
   * ligne hiérarchique invisible à ceux qui en font partie. Ce qui reste sous
   * portée, c'est `accessible` : une **tentative de lecture**, pas une
   * supposition, donc la même réponse que celle qu'obtiendrait le clic.
   *
   * L'isolation par entreprise, elle, n'est pas levée : `runWithoutAuthzScope`
   * ne touche qu'à la portée (`HRP-017`), jamais au `tenant_id` (`HRP-011`).
   */
  async managerAffiche(managerId: string | null): Promise<ManagerAffiche | null> {
    if (managerId === null) return null;

    // `await` **à l'intérieur** de la sortie de portée, et non en dehors : une
    // promesse Prisma ne s'exécute qu'à sa résolution, et la rendre au
    // contexte appelant la ferait repasser par la portée qu'on vient de
    // quitter. Le piège est silencieux — la requête réussit, elle ne rend
    // simplement rien.
    const ligne = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findFirst({
        where: { id: managerId },
        select: { id: true, firstName: true, lastName: true },
      }),
    );
    if (!ligne) return null;

    const dansLaPortee = await this.prisma.db.employee.findFirst({
      where: { id: managerId },
      select: { id: true },
    });

    return {
      id: ligne.id,
      prenom: ligne.firstName,
      nom: ligne.lastName,
      accessible: dansLaPortee !== null,
    };
  }

  /**
   * Consigne la consultation d'un dossier portant des champs sensibles
   * (`HRP-040`, DoD).
   *
   * Deux choix, et le second compte autant que le premier :
   *
   *  • **seules les consultations qui ont livré du sensible** sont écrites.
   *    Tracer toutes les lectures noierait celles qui importent dans le bruit
   *    d'un annuaire parcouru, et ferait une ligne de journal par ligne de
   *    liste ;
   *  • **les codes des champs, jamais leurs valeurs.** Le journal se relit,
   *    et y recopier le contenu d'un champ sensible le rendrait lisible à qui
   *    détient le droit d'audit sans détenir celui de lire ce champ.
   */
  async consignerConsultation(id: string, champs: readonly string[]): Promise<void> {
    if (champs.length === 0) return;

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.EMPLOYE,
      resourceId: id,
      action: AUDIT_ACTIONS.CONSULTER,
      after: { champsSensibles: [...champs].sort() },
      reason: 'consultation d’un dossier portant des champs sensibles',
    });
  }

  /**
   * Le dossier **et son compte** (`HRP-038`, CA-1).
   *
   * Un appel distinct de `lire`, parce que la fiche se lit partout —
   * annuaire, organigramme, listes de rattachement — et qu'y faire voyager
   * l'état d'un compte imposerait une jointure dont presque aucune de ces
   * lectures n'a besoin.
   */
  async lireAvecCompte(id: string): Promise<EmployeAvecCompte> {
    const ligne = await this.exiger(id);
    return { employe: fiche(ligne), compte: await this.compteDe(ligne.userId) };
  }

  /**
   * Collaborateurs laissés sans manager (`CA-5`).
   *
   * **Dérivé, jamais stocké** — comme l'organigramme (`HRP-033`). Un rapport
   * enregistré se périmerait dès la première réaffectation et il faudrait
   * alors penser à l'effacer ; recalculé, il est juste par construction.
   *
   * Deux anomalies, pas une : le dossier n'a aucun manager, ou il en a un qui
   * est parti. La seconde est la plus insidieuse — l'organigramme paraît
   * complet, et c'est seulement quand une demande de congé cherche son
   * valideur qu'on découvre le trou.
   */
  async collaborateursSansManager(): Promise<CollaborateurSansManager[]> {
    const lignes = await this.prisma.db.employee.findMany({
      where: {
        status: { not: STATUT_TERMINAL },
        OR: [{ managerId: null }, { manager: { status: STATUT_TERMINAL } }],
      },
      select: {
        id: true,
        employeeNumber: true,
        firstName: true,
        lastName: true,
        managerId: true,
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });

    return lignes.map((ligne) => ({
      employeId: ligne.id,
      matricule: ligne.employeeNumber,
      nom: ligne.lastName,
      prenom: ligne.firstName,
      ancienManagerId: ligne.managerId,
    }));
  }

  // -------------------------------------------------------------------------
  // Lien au compte — RG-EMP-03
  // -------------------------------------------------------------------------

  /**
   * Rattache un compte applicatif au dossier (`RG-EMP-03`).
   *
   * **Un compte au plus par dossier, un dossier au plus par compte** : les
   * deux unicités sont en base, et le lien est refusé en 409 plutôt que
   * silencieusement déplacé — rattacher un compte déjà pris à un autre
   * dossier laisserait le premier sans accès sans que personne l'ait demandé.
   *
   * Le compte est lu par le client filtré : celui d'une autre entreprise est
   * introuvable, donc **404**. Un déclencheur en base refuse de toute façon un
   * compte d'un autre `tenant_id`, parce que l'application n'est pas le seul
   * chemin d'écriture — et parce qu'un tel lien donnerait à son titulaire la
   * portée `PROPRE` sur un dossier qui n'est pas le sien.
   */
  async lierCompte(employeId: string, userId: string): Promise<EmployeAvecCompte> {
    const avant = await this.exiger(employeId);

    const compte = await this.prisma.db.user.findFirst({
      where: { id: userId },
      select: { id: true, email: true, status: true },
    });
    if (!compte) throw ApiException.notFound('user');

    const dejaPris = await this.prisma.db.employee.findFirst({
      where: { userId, id: { not: employeId } },
      select: { id: true },
    });
    if (dejaPris) {
      throw ApiException.conflict(`user ${userId} is already linked to another employee`, [
        { field: 'userId', rule: REFUS_EMPLOYE.COMPTE_DEJA_LIE },
      ]);
    }

    return this.prisma.db.$transaction(async (tx) => {
      const apres = await tx.employee.update({ where: { id: employeId }, data: { userId } });

      await this.consigner(
        tx,
        AUDIT_ACTIONS.MODIFIER,
        employeId,
        { compteId: avant.userId },
        { compteId: userId },
      );

      return { employe: fiche(apres), compte: compteLie(compte) };
    });
  }

  /**
   * Détache le compte, **sans rien supprimer**.
   *
   * Ni le compte ni le dossier ne disparaissent : seul le lien tombe. C'est ce
   * qu'il faut quand un compte a été rattaché au mauvais dossier, et le
   * contraire de ce que fait un départ — lequel garde le lien et coupe
   * l'accès.
   */
  async delierCompte(employeId: string): Promise<EmployeAvecCompte> {
    const avant = await this.exiger(employeId);
    if (avant.userId === null) return { employe: fiche(avant), compte: null };

    return this.prisma.db.$transaction(async (tx) => {
      const apres = await tx.employee.update({
        where: { id: employeId },
        data: { userId: null },
      });

      await this.consigner(
        tx,
        AUDIT_ACTIONS.MODIFIER,
        employeId,
        { compteId: avant.userId },
        { compteId: null },
      );

      return { employe: fiche(apres), compte: null };
    });
  }

  /** Le compte, tel que la fiche le montre. `null` : aucun rattachement. */
  private async compteDe(userId: string | null): Promise<CompteLie | null> {
    if (userId === null) return null;

    const compte = await this.prisma.db.user.findFirst({
      where: { id: userId },
      select: { id: true, email: true, status: true },
    });
    return compte ? compteLie(compte) : null;
  }

  // -------------------------------------------------------------------------
  // Création
  // -------------------------------------------------------------------------

  async creer(saisie: CreerEmployeInput): Promise<EmployeFiche> {
    // **Le service valide lui-même.** Le contrôleur le fait déjà par son
    // `zodPipe`, mais il n'est pas le seul appelant : l'import CSV
    // (`HRP-047`) et l'assistant de création (`HRP-048`) entrent ici
    // directement. Sans cette ligne, le matricule ne serait normalisé que par
    // la porte HTTP — et `e-001` importé coexisterait avec `E-001` saisi,
    // deux dossiers pour une personne là où l'unicité croit n'en garder
    // qu'un. Reparser une entrée déjà valide ne coûte rien et ne change rien.
    const input = await this.resoudreAffectation(null, this.valider(creerEmployeSchema, saisie));
    this.verifierNaissance(input.dateNaissance ?? null, input.dateEmbauche);

    // Avant toute écriture : le plafond de l'offre (`HRP-021`, CA-4). Il
    // appartient au contrat d'abonnement, pas à ce domaine — d'où l'appel
    // plutôt qu'une seconde règle écrite ici.
    await this.abonnement.assurerCapaciteEmploye(
      requireTenantId(),
      await this.prisma.db.employee.count({ where: { status: { not: STATUT_TERMINAL } } }),
    );

    await this.exigerRattachementsActifs(input);
    // Un manager est vérifié existant, pas « sans boucle » : un dossier qui
    // naît n'est le manager de personne, aucune chaîne ne peut donc se
    // refermer sur lui. Le refus de boucle (`HRP-037`) porte sur la
    // modification, où le dossier a déjà une équipe.
    const managerId = input.managerId ?? null;
    if (managerId !== null) await this.exiger(managerId);

    const precedent = input.reembaucheDeId ?? null;
    if (precedent !== null) await this.exigerDossierClos(precedent);

    // `HRP-039`, CA-5 — les champs personnalisés sont validés contre la
    // configuration de l'entreprise, pas acceptés tels quels.
    const champsPersonnalises =
      input.champsPersonnalises === undefined
        ? {}
        : await this.validerLesChamps(input.champsPersonnalises, {});

    const demandePosteId = input.demandePosteId ?? null;

    const { resultat: cree, suites } = await this.prisma.db.$transaction(async (tx) => {
      const matricule =
        input.matricule ??
        (await attribuerCode(tx, 'EMPLOYE', (prefixe) => this.matricules(tx, prefixe)));
      const employe = await this.creerOuRefuserLeDouble(() =>
        tx.employee.create({
          data: {
            // Écrit parce que le type Prisma l'exige ; la valeur est de toute
            // façon réécrite sur le tenant en portée (`HRP-011`).
            tenantId: requireTenantId(),
            employeeNumber: matricule,
            firstName: input.prenom,
            lastName: input.nom,
            workEmail: input.emailPro,
            jobTitle: input.poste,
            departmentId: input.departementId,
            teamId: input.equipeId ?? null,
            jobRoleId: input.roleId ?? null,
            siteId: input.siteId,
            gradeId: input.gradeId ?? null,
            managerId,
            rehiredFromId: precedent,
            // Un dossier naît en pré-intégration. En sortir est une transition
            // tracée, pas un état de départ qu'on choisit au formulaire.
            status: STATUT_INITIAL,
            hireDate: versDate(input.dateEmbauche),
            // `HRP-059` — absent du corps, le dossier prend le défaut de la
            // colonne : la semaine de cinq jours pleines.
            ...(input.rythmeTravail !== undefined ? { workPattern: input.rythmeTravail } : {}),
            customFields: champsPersonnalises as object,
            ...etatCivil(input),
            ...coordonnees(input),
          },
        }),
      );

      const resultat = fiche(employe);
      await this.consigner(tx, AUDIT_ACTIONS.CREER, resultat.id, null, resultat);

      /*
       * `HRP-115`, `CA-3` — le dossier **annonce**, il ne rattache pas : il
       * ne sait pas ce qu'est une demande de poste (`HRP-088`, même
       * partage). L'écriture se fait **ici**, dans la transaction de la
       * création, parce qu'un dossier créé et non rattaché est l'état qu'on
       * ne rattrape qu'à la main.
       */
      const suites =
        demandePosteId === null
          ? []
          : await this.evenements.embaucheDans(tx, {
              employeId: resultat.id,
              demandePosteId,
            });

      // Par l'adresse seule : un matricule attribué par la série peut tomber
      // sur celui qu'un fichier citait pour quelqu'un d'autre.
      const attendus = await this.rattacherEnAttente(tx, [
        {
          id: resultat.id,
          nom: `${resultat.prenom} ${resultat.nom}`,
          references: [resultat.emailPro],
        },
      ]);

      return { resultat, suites: [...suites, ...attendus.suites] };
    });

    await this.evenements.notifier(suites);

    // `HRP-055`, CA-1 — la checklist d'intégration s'instancie depuis le
    // modèle, **après** la transaction du dossier : une résolution de rôle
    // qui échoue ne doit pas faire perdre l'embauche qu'on vient de saisir.
    // La checklist se rattrape ; la fiche, non.
    await this.instancierLaChecklist(cree.id, 'INTEGRATION', cree.dateEmbauche);

    return cree;
  }

  /**
   * Rattache aux nouveaux venus les employés importés **avant** eux et qui les
   * citaient comme manager.
   *
   * Hors portée d'autorisation : c'est la conséquence d'une arrivée, et les
   * collaborateurs peuvent être sur un site que l'auteur ne gère pas. Un lien
   * qui fermerait une boucle est laissé en attente, jamais forcé.
   */
  async rattacherEnAttente(
    tx: ClientTransactionDossier,
    arrivants: readonly { id: string; nom: string; references: readonly string[] }[],
  ): Promise<{ rattaches: number; suites: readonly SuiteDeDossier[] }> {
    const parReference = new Map(
      arrivants.flatMap((arrivant) =>
        arrivant.references.map((reference) => [reference.trim().toLowerCase(), arrivant] as const),
      ),
    );
    if (parReference.size === 0) return { rattaches: 0, suites: [] };

    return runWithoutAuthzScope(async () => {
      const enAttente = await tx.employee.findMany({
        where: {
          managerId: null,
          pendingManagerRef: { in: [...parReference.keys()] },
          status: { not: STATUT_TERMINAL },
        },
        select: { id: true, pendingManagerRef: true },
      });
      if (enAttente.length === 0) return { rattaches: 0, suites: [] };

      const client = tx as unknown as ClientSql;
      const suites: SuiteDeDossier[] = [];
      let rattaches = 0;
      await verrouillerLaHierarchie(client, requireTenantId());

      for (const employe of enAttente) {
        const manager = parReference.get(employe.pendingManagerRef ?? '');
        if (!manager) continue;
        const verdict = await verifierBoucleManager(
          client,
          requireTenantId(),
          employe.id,
          manager.id,
        );
        if (verdict.chemin !== null || verdict.tronquee) {
          logger.warn('Manager attendu non rattaché : boucle', { employeId: employe.id });
          continue;
        }

        await tx.employee.update({ where: { id: employe.id }, data: { managerId: manager.id } });
        await this.historique.consigner(tx as unknown as ClientHistorique, [
          {
            employeId: employe.id,
            type: 'MANAGER',
            avant: null,
            apres: manager.nom,
            refApres: manager.id,
            dateEffet: jourDe(new Date()),
            motif: 'manager cité à l’import, arrivé depuis',
            applique: true,
          },
        ]);
        await this.consigner(
          tx,
          AUDIT_ACTIONS.CHANGER_MANAGER,
          employe.id,
          { managerId: null },
          { managerId: manager.id },
        );
        suites.push(
          ...(await this.evenements.managerChangeDans(tx, {
            employeId: employe.id,
            ancienManagerId: null,
            nouveauManagerId: manager.id,
          })),
        );
        rattaches += 1;
      }
      return { rattaches, suites };
    });
  }

  /** À appeler une fois la transaction close (`HRP-060`). */
  async notifierLesSuites(suites: readonly SuiteDeDossier[]): Promise<void> {
    await this.evenements.notifier(suites);
  }

  /** L'offre couvre-t-elle `nouveaux` employés de plus ? */
  async exigerCapacite(nouveaux: number): Promise<void> {
    if (nouveaux <= 0) return;
    const actifs = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.count({ where: { status: { not: STATUT_TERMINAL } } }),
    );
    await this.abonnement.assurerCapaciteEmploye(requireTenantId(), actifs + nouveaux - 1);
  }

  /** Le manager cité à l'import et pas encore arrivé. */
  async managerAttendu(id: string): Promise<string | null> {
    const ligne = await this.prisma.db.employee.findFirst({
      where: { id },
      select: { pendingManagerRef: true },
    });
    return ligne?.pendingManagerRef ?? null;
  }

  /**
   * Instancie une checklist sans faire échouer l'écriture qui l'a déclenchée.
   *
   * Elle est **conséquence** et non condition : un modèle mal formé ou une
   * base indisponible une seconde ne doivent pas refuser une embauche. Le
   * manque se voit — la checklist est absente de l'écran — et se rattrape au
   * prochain enregistrement, l'unicité empêchant tout doublon.
   */
  private async instancierLaChecklist(
    employeId: string,
    type: TypeChecklist,
    dateReference: string | null,
  ): Promise<void> {
    if (dateReference === null) return;

    try {
      await this.checklists.instancier(employeId, type, dateReference);
    } catch (erreur) {
      logger.error('Checklist non instanciée', {
        employeId,
        type,
        error: (erreur as Error).message,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Modification
  // -------------------------------------------------------------------------

  /**
   * Modifie un dossier. Ni le matricule, ni la date d'embauche, ni le statut.
   *
   * Un **changement de manager** sort par sa propre entrée d'audit, même
   * lorsqu'il arrive dans la même requête qu'une correction de poste : il
   * déplace la personne dans l'organigramme, change qui l'évalue et qui valide
   * ses congés. Une ligne « modifié » ne laisserait rien deviner de cela.
   */
  async modifier(
    id: string,
    saisie: ModifierEmployeInput,
    effet: EffetInput = {},
    /**
     * Exécuté **en tête de la transaction d'écriture** : l'approbation d'un
     * changement à quatre yeux y passe la demande à `APPROUVEE`, si bien
     * qu'un refus de boucle rejoué au jour de l'approbation défait aussi
     * l'approbation. Un second chemin d'écriture aurait fini par ne plus
     * tenir l'historique ni le refus de boucle (`HRP-039`, `HRP-070`).
     */
    avantEcriture?: (tx: TransactionModification) => Promise<void>,
  ): Promise<EmployeFiche> {
    const avant = await this.exiger(id);
    const input = await this.resoudreAffectation(
      etatStructurel(avant),
      this.valider(modifierEmployeSchema, saisie),
    );
    if (input.dateNaissance !== undefined) {
      this.verifierNaissance(input.dateNaissance, dateCivile(avant.hireDate) as string);
    }

    // `CA-2` de `HRP-043` — une date d'effet future **n'est pas appliquée**.
    // Elle entre à l'historique comme à venir, et la tâche quotidienne la
    // portera sur la fiche le jour dit.
    const aujourdhui = jourDe(new Date());
    const dateEffet = effet.dateEffet ?? aujourdhui;
    const differe = dateEffet > aujourdhui;

    await this.exigerRattachementsActifs(input);

    // Fusionnée, jamais réécrite en bloc : un champ sensible que l'écran n'a
    // pas eu le droit d'afficher ne revient pas dans la requête, et une
    // réécriture l'effacerait à chaque enregistrement (`HRP-035`, CA-5).
    const champsPersonnalises =
      input.champsPersonnalises === undefined
        ? undefined
        : await this.validerLesChamps(
            input.champsPersonnalises,
            fiche(avant).champsPersonnalises as Record<string, ValeurChamp>,
          );

    const changeDeManager =
      !differe && input.managerId !== undefined && (input.managerId ?? null) !== avant.managerId;
    const nouveauManager = input.managerId ?? null;
    if (changeDeManager && nouveauManager !== null && nouveauManager !== id) {
      // Lu hors transaction, et c'est volontaire : un manager d'une autre
      // entreprise doit répondre **404** (il n'existe pas), pas 409. Le refus
      // de boucle, lui, est repris dans la transaction juste après.
      await this.exiger(nouveauManager);
    }

    const { resultat, suites } = await this.prisma.db.$transaction(async (tx) => {
      if (avantEcriture) await avantEcriture(tx as unknown as TransactionModification);

      // `RG-EMP-02` — la vérification et l'écriture dans la **même
      // transaction**, derrière un verrou par entreprise : sans lui, deux
      // réorganisations concurrentes concluent chacune à l'absence de boucle
      // et la referment ensemble (`CA-5`).
      if (changeDeManager) {
        await verrouillerLaHierarchie(tx as unknown as ClientSql, requireTenantId());
        await this.refuserLaBoucle(tx as unknown as ClientSql, id, nouveauManager);
      }

      // Un effet différé ne porte que sur les champs **structurants** : une
      // correction de numéro de téléphone saisie dans la même requête
      // s'applique tout de suite. Les faire attendre ensemble obligerait à
      // choisir entre repousser une correction évidente et avancer une
      // promotion.
      const structurels = {
        ...(input.poste !== undefined ? { jobTitle: input.poste } : {}),
        ...(input.departementId !== undefined ? { departmentId: input.departementId } : {}),
        ...(input.equipeId !== undefined ? { teamId: input.equipeId ?? null } : {}),
        ...(input.roleId !== undefined ? { jobRoleId: input.roleId ?? null } : {}),
        ...(input.siteId !== undefined ? { siteId: input.siteId } : {}),
        ...(input.gradeId !== undefined ? { gradeId: input.gradeId ?? null } : {}),
        ...(input.managerId !== undefined ? { managerId: input.managerId ?? null } : {}),
      };

      const apres = await this.creerOuRefuserLeDouble(() =>
        tx.employee.update({
          where: { id },
          data: {
            ...(input.prenom !== undefined ? { firstName: input.prenom } : {}),
            ...(input.nom !== undefined ? { lastName: input.nom } : {}),
            ...(input.emailPro !== undefined ? { workEmail: input.emailPro } : {}),
            ...(input.rythmeTravail !== undefined ? { workPattern: input.rythmeTravail } : {}),
            ...(differe ? {} : structurels),
            ...(champsPersonnalises !== undefined
              ? { customFields: champsPersonnalises as object }
              : {}),
            ...etatCivil(input),
            ...coordonnees(input),
          },
        }),
      );

      // `CA-1` — l'historique se construit **ici**, dans la transaction de la
      // modification, et jamais par une seconde saisie.
      await this.historique.consigner(
        tx as unknown as ClientHistorique,
        await this.changementsStructurants(avant, input, dateEffet, !differe, effet.motif ?? null),
      );

      const resultat = fiche(apres);

      // Champ par champ (DoD) — et aucune entrée lorsque rien n'a bougé : une
      // ligne « modifié » sans différence ferait croire à un geste qui n'a pas
      // eu lieu, le jour où l'on remonte le journal pour comprendre.
      const changements = difference(
        fiche(avant) as unknown as Valeurs,
        resultat as unknown as Valeurs,
      );
      if (Object.keys(changements.apres).length > 0) {
        await this.consigner(tx, AUDIT_ACTIONS.MODIFIER, id, changements.avant, changements.apres);
      }

      if (changeDeManager) {
        await this.consigner(
          tx,
          AUDIT_ACTIONS.CHANGER_MANAGER,
          id,
          { managerId: avant.managerId },
          { managerId: resultat.managerId },
        );
      }

      // `HRP-088`, `RG-EVA-07` — les domaines qui suivent le rattachement en
      // tirent les conséquences **dans cette transaction** : une mutation
      // enregistrée dont l'évaluation serait restée chez l'ancien manager
      // décrirait un fait qui n'a pas eu lieu (`HRP-026`). Ce service ne
      // sait pas ce qu'ils font, et c'est le but.
      const suites = changeDeManager
        ? await this.evenements.managerChangeDans(tx, {
            employeId: id,
            ancienManagerId: avant.managerId,
            nouveauManagerId: resultat.managerId,
          })
        : [];

      return { resultat, suites };
    });

    // Hors transaction : une panne du service de messagerie ne doit pas
    // faire perdre la mutation (`HRP-060`, `HRP-086`, même arbitrage).
    await this.evenements.notifier(suites);
    return resultat;
  }

  /**
   * Vérifie, **sans rien écrire**, qu'un changement structurant serait
   * applicable aujourd'hui : rattachements actifs, manager existant, pas de
   * boucle. Appelé à la demande d'un changement à quatre yeux, pour que
   * l'approbateur ne reçoive pas une demande qui ne peut pas aboutir ; la
   * vérification est **rejouée** à l'approbation par `modifier`, la
   * hiérarchie ayant pu bouger entre-temps (`HRP-043`, même arbitrage).
   */
  async verifierStructurels(id: string, saisie: ModifierEmployeInput): Promise<void> {
    const input = this.valider(modifierEmployeSchema, saisie);
    await this.exigerRattachementsActifs(input);
    if (input.managerId === undefined) return;
    const nouveauManager = input.managerId ?? null;
    if (nouveauManager !== null && nouveauManager !== id) await this.exiger(nouveauManager);
    await this.refuserLaBoucle(this.prisma.db as unknown as ClientSql, id, nouveauManager);
  }

  // -------------------------------------------------------------------------
  // Statut
  // -------------------------------------------------------------------------

  /**
   * Fait avancer le dossier dans son cycle de vie (`CA-2`).
   *
   * Le refus nomme les transitions **encore possibles** plutôt que de dire
   * seulement non : l'écran peut alors expliquer, et l'appelant d'un import
   * corriger son fichier sans relire la documentation.
   */
  async changerStatut(id: string, input: ChangerStatutEmployeInput): Promise<EmployeFiche> {
    const avant = await this.exiger(id);
    const depuis = avant.status as EmployeStatut;

    if (!transitionAutorisee(depuis, input.statut)) {
      throw ApiException.conflict(`employee ${id} cannot move from ${depuis} to ${input.statut}`, [
        {
          field: 'statut',
          rule: REFUS_EMPLOYE.TRANSITION_REFUSEE,
          params: { depuis, possibles: transitionsDepuis(depuis).join(',') },
        },
      ]);
    }

    const change = await this.prisma.db.$transaction(async (tx) => {
      const apres = await tx.employee.update({
        where: { id },
        data: {
          status: input.statut,
          departureDate: input.dateSortie != null ? versDate(input.dateSortie) : null,
        },
      });

      const resultat = fiche(apres);
      await this.consigner(
        tx,
        AUDIT_ACTIONS.CHANGER_STATUT,
        id,
        { statut: depuis, dateSortie: dateCivile(avant.departureDate) },
        { statut: resultat.statut, dateSortie: resultat.dateSortie },
        input.motif ?? null,
      );

      // Un changement de statut est un événement de carrière : il entre à
      // l'historique au même titre qu'une promotion (`HRP-043`).
      await this.historique.consigner(tx as unknown as ClientHistorique, [
        {
          employeId: id,
          type: 'STATUT',
          avant: depuis,
          apres: resultat.statut,
          dateEffet: resultat.dateSortie ?? jourDe(new Date()),
          motif: input.motif ?? null,
          applique: true,
        },
      ]);

      // `HRP-088`, `CA-7` — le départ effectif annule ce qui n'aboutira pas.
      // Posé sur le **statut d'arrivée** et non sur la saisie d'une date de
      // sortie : un préavis n'annule rien, la personne travaille encore et
      // son évaluation se mène (`STATUTS_EVALUABLES` garde `NOTICE`).
      if (input.statut === STATUT_TERMINAL) {
        await this.evenements.departDans(tx, { employeId: id });
      }

      return resultat;
    });

    // `HRP-055`, CA-4 — une date de départ saisie ouvre la checklist de
    // départ, où figure la désactivation du compte comme tâche automatique.
    await this.instancierLaChecklist(id, 'DEPART', change.dateSortie);

    return change;
  }

  /** Effectif comptant dans l'offre : tout sauf les partis. */
  async compterEffectif(): Promise<number> {
    return this.prisma.db.employee.count({ where: { status: { not: STATUT_TERMINAL } } });
  }

  // -------------------------------------------------------------------------
  // Salaire — table séparée, permission séparée
  // -------------------------------------------------------------------------

  /**
   * Salaire d'un employé, ou `null` s'il n'en porte aucun.
   *
   * **Ce service ne vérifie pas la permission** et c'est délibéré : la garde
   * globale (`HRP-017`) le fait sur l'endpoint, une fois, et un service qui
   * referait le contrôle à sa façon finirait par le faire autrement. Ce qu'il
   * garantit, lui, c'est que le salaire ne sort **jamais** avec la fiche :
   * aucun appelant ne peut l'obtenir sans l'avoir demandé.
   */
  async lireSalaire(employeId: string): Promise<SalaireFiche | null> {
    await this.exiger(employeId);
    const ligne = await this.prisma.db.employeeSalary.findFirst({
      where: { employeeId: employeId },
    });
    return ligne ? ficheSalaire(ligne) : null;
  }

  /** Pose ou remplace le salaire courant. Le montant part masqué au journal. */
  async definirSalaire(
    employeId: string,
    montant: string,
    devise: string,
    effetAu: string,
  ): Promise<SalaireFiche> {
    await this.exiger(employeId);

    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.employeeSalary.findFirst({ where: { employeeId: employeId } });

      const ligne = avant
        ? await tx.employeeSalary.update({
            where: { id: avant.id },
            data: { amount: montant, currency: devise, effectiveFrom: versDate(effetAu) },
          })
        : await tx.employeeSalary.create({
            data: {
              tenantId: requireTenantId(),
              employeeId: employeId,
              amount: montant,
              currency: devise,
              effectiveFrom: versDate(effetAu),
            },
          });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.SALAIRE,
          resourceId: employeId,
          action: avant ? AUDIT_ACTIONS.MODIFIER : AUDIT_ACTIONS.CREER,
          before: avant ? { salaire: avant.amount.toFixed(2) } : null,
          after: { salaire: montant },
          // Le montant est **stocké** au journal et masqué à la lecture, comme
          // partout (`HRP-026`, CA-3) : un journal qui n'aurait pas conservé
          // l'ancien salaire ne prouverait rien le jour où la question se pose.
          sensitiveFields: ['salaire'],
        },
        tx,
      );

      // `CA-4` — l'entrée existe pour tout le monde en base, et la lecture la
      // retire à qui n'a pas `employes.salaire.consulter`. L'inverse — ne pas
      // l'écrire — rendrait l'historique dépendant de qui a saisi.
      await this.historique.consigner(tx as unknown as ClientHistorique, [
        {
          employeId: employeId,
          type: 'SALAIRE',
          avant: avant ? avant.amount.toFixed(2) : null,
          apres: montant,
          dateEffet: effetAu,
          applique: true,
        },
      ]);

      return ficheSalaire(ligne);
    });
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Valide une saisie contre son schéma, en rendant un **422 d'API** plutôt
   * qu'une erreur Zod.
   *
   * Le contrôleur n'est pas le seul appelant (voir `creer`), et une erreur
   * brute qui remonterait d'un import se présenterait en 500 — une panne, là
   * où il s'agit d'une ligne de fichier mal formée.
   */
  private valider<T>(schema: { safeParse(valeur: unknown): SafeParse<T> }, saisie: unknown): T {
    const resultat = schema.safeParse(saisie);
    if (!resultat.success) throw ApiException.validation(toDetails(resultat.error));
    return resultat.data;
  }

  /** Le dossier, ou 404 : hors entreprise ou hors portée, il n'existe pas. */
  /**
   * Les changements **structurants** d'une modification, libellés résolus
   * (`HRP-043`, CA-1).
   *
   * Les libellés sont figés dans l'entrée, et non recalculés à la lecture : un
   * département renommé ou archivé raconterait sinon l'organisation
   * d'aujourd'hui plutôt que celle du jour du changement. La **référence**,
   * elle, sert à appliquer un effet différé — ce qui se lit et ce qui
   * s'applique ne sont pas la même chose.
   */
  private async changementsStructurants(
    avant: LigneEmploye,
    input: ModifierEmployeInput,
    dateEffet: string,
    applique: boolean,
    motif: string | null,
  ): Promise<ChangementAConsigner[]> {
    const changements: ChangementAConsigner[] = [];
    const commun = { employeId: avant.id, dateEffet, motif, applique };

    const roleChange = input.roleId !== undefined && (input.roleId ?? null) !== avant.jobRoleId;
    if ((input.poste !== undefined && input.poste !== avant.jobTitle) || roleChange) {
      changements.push({
        ...commun,
        type: 'POSTE',
        avant: avant.jobTitle,
        apres: input.poste ?? avant.jobTitle,
        // Le rôle voyage avec l'intitulé qu'il donne : un effet différé doit
        // poser les deux le même jour.
        refApres: (input.roleId === undefined ? avant.jobRoleId : input.roleId) ?? null,
      });
    }

    const reference = async (
      type: TypeRattachement,
      ancien: string | null,
      nouveau: string | null | undefined,
    ): Promise<void> => {
      if (nouveau === undefined || (nouveau ?? null) === ancien) return;
      changements.push({
        ...commun,
        type,
        avant: await this.libelle(type, ancien),
        apres: await this.libelle(type, nouveau ?? null),
        refApres: nouveau ?? null,
      });
    };

    await reference('DEPARTEMENT', avant.departmentId, input.departementId);
    await reference('EQUIPE', avant.teamId, input.equipeId);
    await reference('SITE', avant.siteId, input.siteId);
    await reference('GRADE', avant.gradeId, input.gradeId);

    if (input.managerId !== undefined && (input.managerId ?? null) !== avant.managerId) {
      changements.push({
        ...commun,
        type: 'MANAGER',
        avant: await this.nomDe(avant.managerId),
        apres: await this.nomDe(input.managerId ?? null),
        refApres: input.managerId ?? null,
      });
    }

    return changements;
  }

  /** Libellé d'une entité de structure, ou `null` si elle n'était pas posée. */
  private async libelle(type: TypeRattachement, id: string | null): Promise<string | null> {
    if (id === null) return null;

    if (type === 'DEPARTEMENT') {
      const ligne = await this.prisma.db.department.findFirst({
        where: { id },
        select: { name: true },
      });
      return ligne?.name ?? null;
    }
    if (type === 'EQUIPE') {
      const ligne = await this.prisma.db.team.findFirst({ where: { id }, select: { name: true } });
      return ligne?.name ?? null;
    }
    if (type === 'SITE') {
      const ligne = await this.prisma.db.site.findFirst({ where: { id }, select: { name: true } });
      return ligne?.name ?? null;
    }
    const ligne = await this.prisma.db.grade.findFirst({ where: { id }, select: { name: true } });
    return ligne?.name ?? null;
  }

  /** Nom d'un manager, lu hors portée : voir `managerAffiche`. */
  private async nomDe(id: string | null): Promise<string | null> {
    if (id === null) return null;
    const manager = await this.managerAffiche(id);
    return manager ? `${manager.prenom} ${manager.nom}` : null;
  }

  /**
   * Valide les valeurs de champs personnalisés contre la configuration de
   * l'entreprise (`HRP-035`, `HRP-039` CA-5).
   *
   * Les champs **sensibles sont inclus** dans la validation, et c'est
   * délibéré : la permission de lecture est une affaire d'endpoint
   * (`HRP-017`). Un service qui filtrerait ici laisserait passer une valeur
   * hors liste sur un champ sensible dès que l'appelant n'a pas le droit de
   * le voir — une règle métier qui s'évanouit avec un droit de lecture.
   */
  private async validerLesChamps(
    saisie: Record<string, unknown> | undefined,
    existantes: Record<string, ValeurChamp>,
  ): Promise<Record<string, ValeurChamp>> {
    const champs = await this.champs.listerChamps(false, true);
    return this.valider(schemaValeursChamps(champs, existantes), saisie ?? {});
  }

  /** Le matricule qu'aurait le prochain dossier. Affiché, jamais réservé. */
  async prochainMatricule(): Promise<string> {
    return annoncerCode('EMPLOYE', (prefixe) => this.matricules(this.prisma.db, prefixe));
  }

  /**
   * Les matricules de la série, **hors portée** : sous celle d'un responsable
   * de site, le rang suivant serait déjà pris par un autre site.
   */
  async matricules(client: Pick<ClientEmploye, 'employee'>, prefixe: string): Promise<string[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await client.employee.findMany({
          where: { employeeNumber: { startsWith: `${prefixe}-` } },
          select: { employeeNumber: true },
        }),
    );
    return lignes.map((ligne) => ligne.employeeNumber);
  }

  /**
   * Met d'accord département, équipe, rôle et poste.
   *
   * Un seul endroit pour la création, la modification et la demande de
   * changement : le rôle entraîne son équipe et donne son intitulé au poste ;
   * changer de département ou d'équipe retire ce qui n'en relève plus.
   */
  async resoudreAffectation<T extends Affectation>(
    actuel: Pick<EtatStructurel, 'poste' | 'departementId' | 'equipeId' | 'roleId'> | null,
    input: T,
  ): Promise<T> {
    const departementId = input.departementId ?? actuel?.departementId;

    if (input.roleId != null) {
      const role = await this.prisma.db.jobRole.findFirst({
        where: { id: input.roleId },
        include: { team: true },
      });
      if (!role) throw ApiException.notFound('job role');
      if (input.equipeId != null && input.equipeId !== role.teamId) {
        this.refuserAffectation('roleId', REFUS_EMPLOYE.ROLE_HORS_EQUIPE);
      }
      if (role.team.departmentId !== departementId) {
        this.refuserAffectation('equipeId', REFUS_EMPLOYE.EQUIPE_HORS_DEPARTEMENT);
      }
      if (input.roleId !== actuel?.roleId) {
        this.refuserSiArchive('roleId', role.status);
        this.refuserSiArchive('equipeId', role.team.status);
      }
      return { ...input, equipeId: role.teamId, poste: role.name };
    }

    const suite = { ...input };

    if (input.equipeId != null) {
      const equipe = await this.prisma.db.team.findFirst({ where: { id: input.equipeId } });
      if (!equipe) throw ApiException.notFound('team');
      if (equipe.departmentId !== departementId) {
        this.refuserAffectation('equipeId', REFUS_EMPLOYE.EQUIPE_HORS_DEPARTEMENT);
      }
      if (input.equipeId !== actuel?.equipeId) this.refuserSiArchive('equipeId', equipe.status);
      if (actuel?.roleId && input.equipeId !== actuel.equipeId) suite.roleId = null;
    } else if (input.equipeId === null) {
      if (actuel?.roleId) suite.roleId = null;
    } else if (actuel?.equipeId && departementId !== actuel.departementId) {
      suite.equipeId = null;
      if (actuel.roleId) suite.roleId = null;
    }

    // Un intitulé saisi à la main n'est plus celui du rôle.
    if (
      suite.roleId === undefined &&
      actuel?.roleId &&
      input.poste !== undefined &&
      input.poste !== actuel.poste
    ) {
      suite.roleId = null;
    }
    return suite;
  }

  private refuserAffectation(champ: string, regle: string): never {
    throw ApiException.validation([{ field: champ, rule: regle }]);
  }

  private verifierNaissance(naissance: string | null, embauche: string): void {
    if (naissance === null || naissanceCoherente(naissance, embauche)) return;
    throw ApiException.validation([
      { field: 'dateNaissance', rule: REFUS_EMPLOYE.DATE_NAISSANCE_INCOHERENTE },
    ]);
  }

  private async exiger(id: string) {
    const employe = await this.prisma.db.employee.findFirst({ where: { id } });
    if (!employe) throw ApiException.notFound('employee');
    return employe;
  }

  /**
   * Refuse un rattachement qui refermerait la hiérarchie (`CA-1`, `CA-2`,
   * `CA-3`).
   *
   * Le refus **nomme la boucle** : « Karim ne peut pas devenir le manager
   * d'Amina, car Amina est déjà le manager de Karim » se construit à partir
   * de `params.chemin`, et « relation circulaire détectée » n'aiderait
   * personne à corriger. Les noms sont lus dans la foulée — la chaîne est
   * bornée à cinquante, il n'y a rien à paginer.
   *
   * La tentative part au journal d'audit : une réorganisation refusée est un
   * fait, et c'est souvent elle qu'on cherche à retrouver ensuite.
   */
  private async refuserLaBoucle(
    tx: ClientSql,
    employeId: string,
    nouveauManagerId: string | null,
  ): Promise<void> {
    const verdict = await verifierBoucleManager(tx, requireTenantId(), employeId, nouveauManagerId);

    if (verdict.chemin === null && !verdict.tronquee) return;

    const regle = verdict.tronquee
      ? REFUS_EMPLOYE.HIERARCHIE_ANORMALE
      : nouveauManagerId === employeId
        ? REFUS_EMPLOYE.MANAGER_SOI_MEME
        : REFUS_EMPLOYE.BOUCLE_MANAGER;

    const chemin = verdict.chemin ?? [];
    await this.audit.consignerDetache({
      resourceType: AUDIT_RESOURCES.EMPLOYE,
      resourceId: employeId,
      action: AUDIT_ACTIONS.ACCES_REFUSE,
      after: { regle, managerPropose: nouveauManagerId, chemin },
    });

    throw ApiException.conflict(
      `manager ${String(nouveauManagerId)} would close a cycle on employee ${employeId}`,
      [
        {
          field: 'managerId',
          rule: regle,
          params: { chemin: await this.nommer(chemin), longueur: chemin.length },
        },
      ],
    );
  }

  /** Les identifiants d'un chemin, rendus lisibles. */
  private async nommer(chemin: readonly string[]): Promise<string> {
    if (chemin.length === 0) return '';

    const lignes = await this.prisma.db.employee.findMany({
      where: { id: { in: [...chemin] } },
      select: { id: true, firstName: true, lastName: true },
    });
    const parId = new Map(
      lignes.map((ligne) => [ligne.id, `${ligne.firstName} ${ligne.lastName}`]),
    );

    return chemin.map((id) => parId.get(id) ?? id).join(' → ');
  }

  /** Le dossier précédent d'une réembauche doit être clos. */
  private async exigerDossierClos(id: string): Promise<void> {
    const precedent = await this.exiger(id);
    if (precedent.status !== STATUT_TERMINAL) {
      throw ApiException.conflict(`employee ${id} has not left and cannot be rehired`, [
        { field: 'reembaucheDeId', rule: REFUS_EMPLOYE.TRANSITION_REFUSEE },
      ]);
    }
  }

  /**
   * Refuse un rattachement à une entité de référence **archivée** (`CA-5`).
   *
   * Les trois sont vérifiées, et pas seulement le département du critère :
   * elles s'archivent toutes les trois de la même façon, et n'en contrôler
   * qu'une ferait de l'archivage des deux autres une décoration d'écran.
   *
   * Lu par le client filtré : une ligne d'une autre entreprise est
   * introuvable, donc **404** — jamais 403, qui révélerait son existence.
   */
  private async exigerRattachementsActifs(input: {
    departementId?: string | null | undefined;
    siteId?: string | null | undefined;
    gradeId?: string | null | undefined;
  }): Promise<void> {
    if (input.departementId != null) {
      const departement = await this.prisma.db.department.findFirst({
        where: { id: input.departementId },
        select: { status: true },
      });
      if (!departement) throw ApiException.notFound('department');
      this.refuserSiArchive('departementId', departement.status);
    }

    if (input.siteId != null) {
      const site = await this.prisma.db.site.findFirst({
        where: { id: input.siteId },
        select: { status: true },
      });
      if (!site) throw ApiException.notFound('site');
      this.refuserSiArchive('siteId', site.status);
    }

    if (input.gradeId != null) {
      const grade = await this.prisma.db.grade.findFirst({
        where: { id: input.gradeId },
        select: { status: true },
      });
      if (!grade) throw ApiException.notFound('grade');
      this.refuserSiArchive('gradeId', grade.status);
    }
  }

  private refuserSiArchive(champ: string, statut: string): void {
    if (statut !== 'ARCHIVED') return;
    throw ApiException.conflict(`${champ} refers to an archived record`, [
      { field: champ, rule: REFUS_EMPLOYE.RATTACHEMENT_ARCHIVE },
    ]);
  }

  /**
   * Traduit une violation d'unicité en **409 nommé**.
   *
   * Matricule et adresse professionnelle sont deux refus distincts : « ce
   * matricule est pris » et « cette adresse est déjà au dossier de quelqu'un »
   * appellent deux corrections différentes.
   */
  private async creerOuRefuserLeDouble<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (erreur) {
      if (!estViolationDUnicite(erreur)) throw erreur;

      const surLEmail = cibleDuDoublon(erreur).includes('work_email');

      throw ApiException.conflict(
        surLEmail
          ? 'work email already used in this tenant'
          : 'employee number already used in this tenant',
        [
          surLEmail
            ? { field: 'emailPro', rule: REFUS_EMPLOYE.EMAIL_PRO_EN_DOUBLE }
            : { field: 'matricule', rule: REFUS_EMPLOYE.MATRICULE_EN_DOUBLE },
        ],
      );
    }
  }

  /** Une entrée d'audit, dans la transaction de l'opération (`HRP-026`, CA-4). */
  private async consigner(
    tx: ClientEmploye,
    action: string,
    resourceId: string,
    before: unknown,
    after: unknown,
    motif: string | null = null,
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.EMPLOYE,
        resourceId,
        action,
        before: (before as Valeurs | null) ?? null,
        after: (after as Valeurs | null) ?? null,
        reason: motif,
      },
      tx,
    );
  }
}

// ---------------------------------------------------------------------------
// Contrats de sortie
// ---------------------------------------------------------------------------

/** Coordonnées personnelles, du contrat vers les colonnes. */
function coordonnees(input: Record<string, unknown>): Record<string, unknown> {
  const CORRESPONDANCE: Readonly<Record<string, string>> = {
    telephone: 'phone',
    telephonePersonnel: 'personalPhone',
    emailPersonnel: 'personalEmail',
    adresse: 'address',
    codePostal: 'postalCode',
    ville: 'city',
    pays: 'country',
    contactUrgenceNom: 'emergencyContactName',
    contactUrgenceLien: 'emergencyContactRelation',
    contactUrgenceTelephone: 'emergencyContactPhone',
  };

  const donnees: Record<string, unknown> = {};
  for (const [contrat, colonne] of Object.entries(CORRESPONDANCE)) {
    if (input[contrat] !== undefined) donnees[colonne] = input[contrat] ?? null;
  }
  return donnees;
}

/** Genre, naissance et régime, du contrat vers les colonnes. */
function etatCivil(input: {
  genre?: Genre | null | undefined;
  dateNaissance?: string | null | undefined;
  regimeHeures?: RegimeHoraire | null | undefined;
}): { gender?: Genre | null; birthDate?: Date | null; weeklyHours?: number | null } {
  return {
    ...(input.genre === undefined ? {} : { gender: input.genre }),
    ...(input.dateNaissance === undefined
      ? {}
      : { birthDate: input.dateNaissance === null ? null : versDate(input.dateNaissance) }),
    ...(input.regimeHeures === undefined ? {} : { weeklyHours: input.regimeHeures }),
  };
}

type TypeRattachement = 'DEPARTEMENT' | 'EQUIPE' | 'SITE' | 'GRADE';

/** La part d'une saisie que `resoudreAffectation` met d'accord. */
interface Affectation {
  poste?: string | undefined;
  departementId?: string | undefined;
  equipeId?: string | null | undefined;
  roleId?: string | null | undefined;
}

/** Les rattachements d'un dossier, dans le vocabulaire du contrat. */
export function etatStructurel(ligne: {
  jobTitle: string;
  departmentId: string;
  teamId: string | null;
  jobRoleId: string | null;
  siteId: string;
  gradeId: string | null;
  managerId: string | null;
}): EtatStructurel {
  return {
    poste: ligne.jobTitle,
    departementId: ligne.departmentId,
    equipeId: ligne.teamId,
    roleId: ligne.jobRoleId,
    siteId: ligne.siteId,
    gradeId: ligne.gradeId,
    managerId: ligne.managerId,
  };
}

interface LigneEmploye {
  id: string;
  employeeNumber: string;
  firstName: string;
  lastName: string;
  workEmail: string;
  jobTitle: string;
  departmentId: string;
  teamId: string | null;
  jobRoleId: string | null;
  gender: Genre | null;
  birthDate: Date | null;
  weeklyHours: number | null;
  siteId: string;
  gradeId: string | null;
  managerId: string | null;
  userId: string | null;
  status: string;
  hireDate: Date;
  departureDate: Date | null;
  rehiredFromId: string | null;
  customFields: unknown;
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
}

function fiche(ligne: LigneEmploye): EmployeFiche {
  return {
    id: ligne.id,
    matricule: ligne.employeeNumber,
    prenom: ligne.firstName,
    nom: ligne.lastName,
    emailPro: ligne.workEmail,
    poste: ligne.jobTitle,
    departementId: ligne.departmentId,
    equipeId: ligne.teamId,
    roleId: ligne.jobRoleId,
    siteId: ligne.siteId,
    gradeId: ligne.gradeId,
    managerId: ligne.managerId,
    userId: ligne.userId,
    statut: ligne.status as EmployeStatut,
    dateEmbauche: dateCivile(ligne.hireDate) as string,
    dateSortie: dateCivile(ligne.departureDate),
    reembaucheDeId: ligne.rehiredFromId,
    champsPersonnalises: (ligne.customFields ?? {}) as Record<string, unknown>,
    // Les coordonnées sont là : c'est la projection du contrôleur qui les
    // retire, pas ce convertisseur (`HRP-040`, CA-3).
    coordonneesLisibles: true,
    rythmeTravail: ligne.workPattern,
    regimeHeures: ligne.weeklyHours as RegimeHoraire | null,
    genre: ligne.gender,
    dateNaissance: dateCivile(ligne.birthDate),
    telephone: ligne.phone,
    telephonePersonnel: ligne.personalPhone,
    emailPersonnel: ligne.personalEmail,
    adresse: ligne.address,
    codePostal: ligne.postalCode,
    ville: ligne.city,
    pays: ligne.country,
    contactUrgenceNom: ligne.emergencyContactName,
    contactUrgenceLien: ligne.emergencyContactRelation,
    contactUrgenceTelephone: ligne.emergencyContactPhone,
  };
}

function compteLie(ligne: { id: string; email: string; status: string }): CompteLie {
  return { id: ligne.id, email: ligne.email, statut: ligne.status };
}

function ficheSalaire(ligne: {
  employeeId: string;
  amount: { toFixed(decimales: number): string };
  currency: string;
  effectiveFrom: Date;
}): SalaireFiche {
  return {
    employeId: ligne.employeeId,
    montant: ligne.amount.toFixed(2),
    devise: ligne.currency,
    effetAu: dateCivile(ligne.effectiveFrom) as string,
  };
}

export { compteDansLEffectif };
