import { Injectable } from '@nestjs/common';
import {
  ACTIONS_DEVELOPPEMENT_ACCUEIL_MAX,
  COLLEGUES_ACCUEIL_MAX,
  DEMANDES_ACCUEIL_MAX,
  DOCUMENTS_ACCUEIL_MAX,
  STATUTS_ACTION_OUVERTS,
  bornesDuMois,
  type ActionSuivie,
  type ActionsCarte,
  type Carte,
  type CalendrierCarte,
  type CollegueCarte,
  type DocumentCarte,
  type EquipeCarte,
  type InformationsCarte,
  type MonEspace,
  type RaisonActionFermee,
  type SoldeConge,
  type DemandeFiche,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { createLogger } from '../common/logger/logger';
import { ApiException } from '../common/errors/api-exception';
import { DocumentsService, type DroitsDocuments } from '../documents/documents.service';
import { DemandeCongesService } from '../conges/demande.service';
import { feriesDuSiteDeLEmploye } from '../conges/feries';
import { SoldeCongesService, jourCourant } from '../conges/solde.service';
import { EntretienService } from '../performance/entretien.service';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('moi');

/** Statuts qui ferment les actions de congé, et la raison qu'on en donne. */
const ACTIONS_FERMEES: Readonly<Record<string, RaisonActionFermee>> = {
  PRE_ONBOARDING: 'PRE_INTEGRATION',
  LEFT: 'PARTI',
};

/**
 * Mon espace — agrégat de l'écran `EMP-ESP-001` (HRP-069, `CA-ESP-01`).
 *
 * Quatre décisions portent ce service.
 *
 * **Un appel, pas six.** Six requêtes au chargement, c'est six occasions
 * d'arriver en retard et un écran qui se construit par morceaux sous les
 * yeux de l'utilisateur ; `NFR-PER-01` demande deux secondes au 95ᵉ
 * centile, et le réseau d'un téléphone en mange la moitié. Le serveur
 * assemble, l'écran peint — même décision qu'en `HRP-062`.
 *
 * **Mais une carte en échec n'emporte pas l'écran.** Un agrégat qui échoue
 * en bloc serait pire que six appels : une panne du calendrier effacerait le
 * solde. Chaque section est donc enveloppée, et l'échec est **une valeur**
 * — journalisée, jamais tue.
 *
 * **Les sections sont assemblées en parallèle.** Elles ne dépendent que du
 * dossier, déjà résolu par la garde de `HRP-068` : les enchaîner aurait
 * additionné leurs latences sans rien gagner.
 *
 * **Rien n'est recalculé ici.** Les soldes viennent de `HRP-058`, les
 * demandes de `HRP-060`, les documents de `HRP-045` — cet agrégat **compose
 * des services existants** et n'a aucune règle à lui. Une carte qui
 * calculerait son propre solde aurait fini par ne pas dire le même chiffre
 * que l'écran des congés.
 */
@Injectable()
export class MonEspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly soldes: SoldeCongesService,
    private readonly demandes: DemandeCongesService,
    private readonly documents: DocumentsService,
    private readonly entretiens: EntretienService,
  ) {}

  async espace(employeId: string, droitsDocuments: DroitsDocuments): Promise<MonEspace> {
    const informations = await this.informations(employeId);

    /*
     * En parallèle : chaque section ne dépend que du dossier, et les
     * enchaîner aurait additionné quatre latences pour un écran qui doit
     * tenir en deux secondes.
     */
    const [equipe, calendrier, soldes, demandes, documents, developpement] = await Promise.all([
      this.carte('equipe', () => this.equipe(employeId)),
      this.carte('calendrier', () => this.calendrier(employeId)),
      this.carte('soldes', () => this.soldes.soldes(employeId)),
      this.carte('demandes', () => this.demandesEnCours(employeId)),
      this.carte('documents', () => this.documentsRecents(droitsDocuments)),
      this.carte('developpement', () => this.actionsDeDeveloppement(employeId)),
    ]);

    return {
      informations,
      equipe,
      calendrier,
      soldes: soldes as Carte<readonly SoldeConge[]>,
      demandes: demandes as Carte<readonly DemandeFiche[]>,
      documents,
      developpement: developpement as Carte<readonly ActionSuivie[]>,
      actions: actionsPour(informations.statut),
    };
  }

  // -------------------------------------------------------------------------
  // Les cartes
  // -------------------------------------------------------------------------

  /**
   * `HRP-091`, `CA-4` — mes actions de développement, les retards en tête.
   *
   * **Le tri ne vient pas de la base** : « en retard » est dérivé
   * (`actionEnRetard`), donc il n'existe aucune colonne sur laquelle trier,
   * et le recalculer ici serait une seconde vérité. Le service de
   * performance les rend déjà triées par échéance ; on remonte celles qui
   * sont en retard, et on s'arrête.
   *
   * **Les actions closes n'y figurent pas** : l'accueil dit ce qui reste à
   * faire, pas ce qui a été fait — c'est l'écran de l'entretien qui tient
   * l'historique.
   */
  private async actionsDeDeveloppement(employeId: string): Promise<readonly ActionSuivie[]> {
    const toutes = await this.entretiens.mesActions(employeId);
    const ouvertes = toutes.filter((action) => STATUTS_ACTION_OUVERTS.includes(action.statut));
    const enRetard = ouvertes.filter((action) => action.enRetard);
    const aVenir = ouvertes.filter((action) => !action.enRetard);
    return [...enRetard, ...aVenir].slice(0, ACTIONS_DEVELOPPEMENT_ACCUEIL_MAX);
  }

  /**
   * Mes informations — **la seule section qui n'est pas close**.
   *
   * Sans elle il n'y a pas d'écran : un agrégat qui ne saurait pas dire qui
   * vous êtes n'a rien à rendre du tout, et une carte « erreur » à la place
   * de son propre nom se lirait comme une panne générale. Elle lève donc,
   * et c'est voulu.
   */
  private async informations(employeId: string): Promise<InformationsCarte> {
    const dossier = await this.prisma.db.employee.findUnique({
      where: { id: employeId },
      select: {
        id: true,
        employeeNumber: true,
        firstName: true,
        lastName: true,
        jobTitle: true,
        workEmail: true,
        status: true,
        hireDate: true,
        department: { select: { name: true } },
        site: { select: { name: true } },
      },
    });
    if (!dossier) throw ApiException.notFound('employe');

    return {
      employeId: dossier.id,
      matricule: dossier.employeeNumber,
      prenom: dossier.firstName,
      nom: dossier.lastName,
      poste: dossier.jobTitle,
      emailPro: dossier.workEmail,
      departement: dossier.department?.name ?? null,
      site: dossier.site?.name ?? null,
      dateEmbauche: jour(dossier.hireDate),
      statut: dossier.status as InformationsCarte['statut'],
    };
  }

  /**
   * Mon équipe (`CA-1`, `CA-2`).
   *
   * **Une requête, jamais une par collègue.** Le manager et ses
   * collaborateurs sortent du même `findMany` — c'est le N+1 que la
   * spécification nomme, et le seul endroit de cet écran où il pouvait
   * naître.
   *
   * La lecture **sort de la portée** : sous portée `propre`, un salarié ne
   * verrait que lui-même, et une carte « mon équipe » qui ne montre que soi
   * n'en est pas une. Ce qui rend la levée acceptable est la projection —
   * un nom et un poste, comme l'annuaire (`HRP-041`) — et l'isolation par
   * entreprise, elle, n'est jamais levée.
   */
  private async equipe(employeId: string): Promise<EquipeCarte> {
    return runWithoutAuthzScope(async () => {
      const moi = await this.prisma.db.employee.findUnique({
        where: { id: employeId },
        select: { managerId: true, department: { select: { name: true } } },
      });

      const departement = moi?.department?.name ?? null;
      if (!moi?.managerId) {
        // `CA-2` — sans manager, la carte montre le département plutôt que
        // de rester vide et muette.
        return { manager: null, collegues: [], departement };
      }

      const lignes = await this.prisma.db.employee.findMany({
        where: {
          status: { not: 'LEFT' },
          OR: [{ managerId: moi.managerId }, { id: moi.managerId }],
        },
        select: { id: true, firstName: true, lastName: true, jobTitle: true },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        take: COLLEGUES_ACCUEIL_MAX + 1,
      });

      const membre = (ligne: (typeof lignes)[number]): CollegueCarte => ({
        employeId: ligne.id,
        nom: `${ligne.firstName} ${ligne.lastName}`,
        poste: ligne.jobTitle,
        estManager: ligne.id === moi.managerId,
      });

      return {
        manager: lignes.filter((ligne) => ligne.id === moi.managerId).map(membre)[0] ?? null,
        // Moi compris : `CA-1` compte six personnes pour un manager et cinq
        // collaborateurs, et je suis l'un des cinq.
        collegues: lignes.filter((ligne) => ligne.id !== moi.managerId).map(membre),
        departement,
      };
    });
  }

  /**
   * Mon calendrier du mois.
   *
   * **Mes absences, pas celles de l'équipe** : le calendrier d'équipe est un
   * autre écran avec d'autres règles de visibilité (`RG-CON-05`), et les
   * confondre ici aurait ouvert une projection que personne n'a demandée.
   */
  private async calendrier(employeId: string): Promise<CalendrierCarte> {
    const { debut, fin } = bornesDuMois(jourCourant().slice(0, 7));

    const lignes = await this.prisma.db.leaveRequest.findMany({
      where: {
        employeeId: employeId,
        status: { in: ['APPROVED', 'PENDING'] },
        startDate: { lte: versDate(fin) },
        endDate: { gte: versDate(debut) },
      },
      select: {
        id: true,
        startDate: true,
        endDate: true,
        status: true,
        leaveType: { select: { name: true, color: true } },
      },
      orderBy: { startDate: 'asc' },
    });

    return {
      mois: debut.slice(0, 7),
      debut,
      fin,
      absences: lignes.map((ligne) => ({
        demandeId: ligne.id,
        typeLibelle: ligne.leaveType.name,
        typeCouleur: ligne.leaveType.color,
        debut: jour(ligne.startDate),
        fin: jour(ligne.endDate),
        statut: ligne.status === 'APPROVED' ? ('VALIDEE' as const) : ('EN_ATTENTE' as const),
      })),
      joursFeries: await this.feriesDuSite(employeId, debut, fin),
    };
  }

  /** Les jours fériés du site du dossier, sur le mois affiché. */
  /**
   * Les fériés du site, lus par le helper partagé avec `HRP-072` : la
   * question n'a qu'une réponse, et une seconde copie aurait divergé au
   * premier calendrier national ajouté.
   */
  private async feriesDuSite(
    employeId: string,
    debut: string,
    fin: string,
  ): Promise<{ date: string; libelle: string }[]> {
    return feriesDuSiteDeLEmploye(this.prisma, employeId, debut, fin);
  }

  /**
   * Mes demandes en cours (`CA-3`).
   *
   * « En cours » et non « toutes » : l'accueil répond à « où en sont mes
   * demandes ? », pas à « qu'ai-je posé l'an dernier ». L'historique complet
   * est à un lien de distance.
   */
  private async demandesEnCours(employeId: string): Promise<DemandeFiche[]> {
    const toutes = await this.demandes.lister(employeId);
    return toutes
      .filter((demande) => demande.statut === 'EN_ATTENTE' || demande.statut === 'VALIDEE')
      .slice(0, DEMANDES_ACCUEIL_MAX);
  }

  /** Mes documents récents, réduits à ce qu'une carte d'accueil montre. */
  private async documentsRecents(droits: DroitsDocuments): Promise<DocumentCarte[]> {
    /*
     * Les **mêmes droits** que l'écran des documents (`HRP-045`) : les
     * recalculer autrement aurait fait deux visibilités, et un responsable
     * RH aurait vu sur son accueil autre chose que dans son dossier.
     */
    const miens = await this.documents.lesMiens(droits);
    return miens.slice(0, DOCUMENTS_ACCUEIL_MAX).map((document) => ({
      id: document.id,
      titre: document.titre,
      categorie: document.categorie,
      joursAvantExpiration: document.joursAvantExpiration,
    }));
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Enveloppe une section : **l'échec devient une valeur**.
   *
   * Journalisé et non tu : une carte qui tombe tous les jours doit se voir
   * dans les journaux, même si l'écran continue de s'afficher. C'est
   * exactement le genre de panne qu'un agrégat tolérant peut rendre
   * invisible, et le `logger.error` est là pour l'empêcher.
   */
  private async carte<T>(nom: string, lecture: () => Promise<T>): Promise<Carte<T>> {
    try {
      return { etat: 'ok', valeur: await lecture() };
    } catch (erreur) {
      logger.error('Carte de Mon espace en échec', {
        carte: nom,
        error: (erreur as Error).message,
      });
      return { etat: 'erreur' };
    }
  }
}

/**
 * Ce que l'écran permet, d'après le statut du dossier (`CA-4`).
 *
 * Décidé **au serveur** : laisser l'écran en juger aurait fait une seconde
 * règle, et c'est elle qu'aurait lue l'utilisateur au moment d'essayer — pour
 * se voir refuser par la première. La raison voyage avec le refus, parce
 * qu'un bouton grisé sans explication se lit comme une panne.
 */
export function actionsPour(statut: string): ActionsCarte {
  const raison = ACTIONS_FERMEES[statut] ?? null;
  return { congePossible: raison === null, raison };
}

function versDate(valeur: string): Date {
  return new Date(`${valeur}T00:00:00.000Z`);
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}
