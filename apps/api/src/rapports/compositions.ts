import {
  COMPOSITIONS,
  type CodeIndicateur,
  type LigneComposition,
  type TypeComposition,
} from '@hrp/shared';
import type { PrismaService } from '../prisma/prisma.service';
import {
  absenteLe,
  campagneDeLaPeriode,
  dossiersDu,
  horizon,
  jour,
  parDossier,
  presentLe,
  presentPendant,
  STATUTS_A_RENDRE_SQL,
  type ContexteCalcul,
} from './calculateurs';

/**
 * La lecture des enregistrements qui composent un chiffre (`HRP-097`,
 * `CA-2`).
 *
 * Quatre décisions portent ce fichier.
 *
 * **Le `where` d'une composition est celui de son calcul**, pris aux mêmes
 * fonctions (`presentLe`, `presentPendant`, `horizon`,
 * `campagneDeLaPeriode`). Deux prédicats écrits séparément auraient fini par
 * ne pas décrire la même population — et c'est précisément en réunion, face
 * à un chiffre contesté, que l'écart se serait vu. Un test fige que, pour
 * tout indicateur dont l'unité est un comptage, **le total recompose la
 * valeur**.
 *
 * **La portée se pose là où elle est posée : sur le dossier.** `Employee`,
 * `LeaveRequest` et `LeaveBalanceMovement` sont dans `SCOPED_MODELS` et se
 * lisent directement ; `EmployeeDocument` et `Evaluation` n'y sont pas — le
 * premier parce que `HRP-045` a posé que c'est la **relation** qui ouvre un
 * document, le second **délibérément** (`HRP-081`, `HRP-089`). Ils sont donc
 * lus **depuis les dossiers du périmètre**, résolus d'abord sous la portée
 * (`HRP-092`, même technique). Les ajouter à `SCOPED_MODELS` aurait été plus
 * court et aurait changé, pour tout le produit, deux décisions prises
 * ailleurs.
 *
 * **Un lecteur par nature d'enregistrement, et non un par indicateur** :
 * treize lecteurs se seraient recopiés cinq fois, et c'est la copie qu'on
 * aurait oublié de corriger. Ce qui change d'un indicateur à l'autre est son
 * `where`, et lui seul.
 *
 * **Les valeurs sont construites sans se soucier des droits** (`HRP-042`,
 * même règle) : c'est `colonnesComposition` qui décide de ce qui sort, et une
 * seule décision vaut mieux que deux qui pourraient différer.
 */

/** Ce qu'on demande à une lecture : une fenêtre, par page ou par curseur. */
export interface Portion {
  take: number;
  skip?: number;
  cursor?: { id: string };
}

type Conditions = Record<string, unknown>;

interface Lecteur {
  compter(prisma: PrismaService, where: Conditions): Promise<number>;
  lire(prisma: PrismaService, where: Conditions, portion: Portion): Promise<LigneComposition[]>;
}

/** `Date` → date civile ISO. Le CSV la reformate ensuite (`CA-5`). */
function civile(valeur: Date | null | undefined): string {
  return valeur ? valeur.toISOString().slice(0, 10) : '';
}

// ---------------------------------------------------------------------------
// Les cinq lecteurs
// ---------------------------------------------------------------------------

const employes: Lecteur = {
  compter: (prisma, where) => prisma.db.employee.count({ where }),
  lire: async (prisma, where, portion) => {
    const lignes = await prisma.db.employee.findMany({
      where,
      select: {
        id: true,
        employeeNumber: true,
        firstName: true,
        lastName: true,
        jobTitle: true,
        hireDate: true,
        departureDate: true,
        department: { select: { name: true } },
        site: { select: { name: true } },
      },
      orderBy: { id: 'asc' },
      ...portion,
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      valeurs: {
        matricule: ligne.employeeNumber,
        nom: ligne.lastName,
        prenom: ligne.firstName,
        poste: ligne.jobTitle,
        departement: ligne.department?.name ?? '',
        site: ligne.site?.name ?? '',
        dateEntree: civile(ligne.hireDate),
        dateDepart: civile(ligne.departureDate),
      },
    }));
  },
};

const absences: Lecteur = {
  compter: (prisma, where) => prisma.db.leaveRequest.count({ where }),
  lire: async (prisma, where, portion) => {
    const lignes = await prisma.db.leaveRequest.findMany({
      where,
      select: {
        id: true,
        startDate: true,
        endDate: true,
        halfDays: true,
        status: true,
        leaveType: { select: { name: true } },
        employee: { select: { employeeNumber: true, firstName: true, lastName: true } },
      },
      orderBy: { id: 'asc' },
      ...portion,
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      valeurs: {
        matricule: ligne.employee.employeeNumber,
        nom: ligne.employee.lastName,
        prenom: ligne.employee.firstName,
        debut: civile(ligne.startDate),
        fin: civile(ligne.endDate),
        demiJournees: String(ligne.halfDays),
        statut: STATUT_DEMANDE[ligne.status] ?? ligne.status,
        type: ligne.leaveType.name,
      },
    }));
  },
};

const documents: Lecteur = {
  compter: (prisma, where) => prisma.db.employeeDocument.count({ where }),
  lire: async (prisma, where, portion) => {
    const lignes = await prisma.db.employeeDocument.findMany({
      where,
      select: {
        id: true,
        title: true,
        category: true,
        expiresOn: true,
        employee: { select: { employeeNumber: true, firstName: true, lastName: true } },
      },
      orderBy: { id: 'asc' },
      ...portion,
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      valeurs: {
        matricule: ligne.employee.employeeNumber,
        nom: ligne.employee.lastName,
        prenom: ligne.employee.firstName,
        titre: ligne.title,
        categorie: ligne.category,
        expireLe: civile(ligne.expiresOn),
      },
    }));
  },
};

const evaluations: Lecteur = {
  compter: (prisma, where) => prisma.db.evaluation.count({ where }),
  lire: async (prisma, where, portion) => {
    const lignes = await prisma.db.evaluation.findMany({
      where,
      select: {
        id: true,
        status: true,
        scoreHundredths: true,
        campaign: { select: { name: true } },
        employee: { select: { employeeNumber: true, firstName: true, lastName: true } },
        evaluator: { select: { firstName: true, lastName: true } },
      },
      orderBy: { id: 'asc' },
      ...portion,
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      valeurs: {
        matricule: ligne.employee.employeeNumber,
        nom: ligne.employee.lastName,
        prenom: ligne.employee.firstName,
        campagne: ligne.campaign.name,
        // `RG-EVA-09` — l'évaluateur est toujours rendu ; « — » dit qu'il n'y
        // a personne, et non qu'on ne le montre pas (`HRP-088`, `HRP-089`).
        evaluateur: ligne.evaluator
          ? `${ligne.evaluator.firstName} ${ligne.evaluator.lastName}`
          : '—',
        statut: STATUT_EVALUATION_LISIBLE[ligne.status] ?? ligne.status,
        score: ligne.scoreHundredths === null ? '' : (ligne.scoreHundredths / 100).toFixed(2),
      },
    }));
  },
};

const mouvements: Lecteur = {
  compter: (prisma, where) => prisma.db.leaveBalanceMovement.count({ where }),
  lire: async (prisma, where, portion) => {
    const lignes = await prisma.db.leaveBalanceMovement.findMany({
      where,
      select: {
        id: true,
        nature: true,
        quantityHalfDays: true,
        effectiveOn: true,
        leaveType: { select: { name: true } },
        employee: { select: { employeeNumber: true, firstName: true, lastName: true } },
      },
      orderBy: { id: 'asc' },
      ...portion,
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      valeurs: {
        matricule: ligne.employee.employeeNumber,
        nom: ligne.employee.lastName,
        prenom: ligne.employee.firstName,
        nature: ligne.nature,
        quantite: String(ligne.quantityHalfDays),
        effetAu: civile(ligne.effectiveOn),
        type: ligne.leaveType.name,
      },
    }));
  },
};

export const LECTEURS: Readonly<Record<TypeComposition, Lecteur>> = {
  EMPLOYE: employes,
  ABSENCE: absences,
  DOCUMENT: documents,
  EVALUATION: evaluations,
  MOUVEMENT_SOLDE: mouvements,
};

// ---------------------------------------------------------------------------
// Les `where`, repris des calculs
// ---------------------------------------------------------------------------

/**
 * Le `where` d'une composition.
 *
 * `dossiers` porte les identifiants du périmètre, résolus sous la portée —
 * il n'est consulté que par les deux natures qui ne sont pas portées en base
 * (`EmployeeDocument`, `Evaluation`).
 */
export type Conditionneur = (contexte: ContexteCalcul, dossiers: readonly string[]) => Conditions;

const departsDeLaPeriode: Conditionneur = (contexte) =>
  dossiersDu(contexte, {
    departureDate: { gte: jour(contexte.periode.debut), lte: jour(contexte.periode.fin) },
  });

const presentsALaFin: Conditionneur = (contexte) =>
  dossiersDu(contexte, presentLe(contexte.periode.fin));

const evaluationsDeLaPeriode = (contexte: ContexteCalcul, dossiers: readonly string[]) => ({
  employeeId: { in: [...dossiers] },
  ...campagneDeLaPeriode(contexte.periode),
});

export const CONDITIONNEURS: Readonly<Record<CodeIndicateur, Conditionneur>> = {
  effectif: presentsALaFin,
  entrees: (contexte) =>
    dossiersDu(contexte, {
      hireDate: { gte: jour(contexte.periode.debut), lte: jour(contexte.periode.fin) },
    }),
  sorties: departsDeLaPeriode,
  // Le numérateur du taux, et non ses effectifs : c'est la question posée.
  turnover: departsDeLaPeriode,
  repartition_departement: presentsALaFin,
  absence_jours: (contexte) => ({
    status: 'APPROVED',
    startDate: { gte: jour(contexte.periode.debut), lte: jour(contexte.periode.fin) },
    ...parDossier(contexte),
  }),
  solde_moyen: (contexte) => ({
    effectiveOn: { lte: jour(contexte.periode.fin) },
    ...parDossier(contexte),
  }),
  completion_evaluations: (contexte, dossiers) => ({
    ...evaluationsDeLaPeriode(contexte, dossiers),
    // `ANNULEE` sort du total comme du numérateur (`HRP-088`) : elle n'était
    // plus attendue, et la lire ici ferait un total qui ne retombe pas.
    status: { not: 'CANCELLED' },
  }),
  distribution_scores: (contexte, dossiers) => ({
    ...evaluationsDeLaPeriode(contexte, dossiers),
    status: 'FINALIZED',
    scoreHundredths: { not: null },
  }),
  absents_aujourdhui: (contexte) => ({
    ...absenteLe(contexte.instant),
    ...parDossier(contexte),
  }),
  absences_a_venir: (contexte) => ({
    status: 'APPROVED',
    startDate: { gt: jour(contexte.instant), lte: horizon(contexte) },
    ...parDossier(contexte),
  }),
  documents_expirant: (contexte, dossiers) => ({
    employeeId: { in: [...dossiers] },
    expiresOn: { lte: horizon(contexte) },
  }),
  evaluations_en_retard: (contexte, dossiers) => ({
    employeeId: { in: [...dossiers] },
    status: { in: STATUTS_A_RENDRE_SQL },
    campaign: { status: 'LAUNCHED', closesOn: { lt: jour(contexte.instant) } },
  }),
  demandes_en_attente: (contexte) => ({ status: 'PENDING', ...parDossier(contexte) }),
};

/**
 * Les natures qui ne sont **pas** portées en base, et qu'il faut donc lire
 * depuis les dossiers du périmètre.
 *
 * Déclarées plutôt que devinées : ajouter un modèle à `SCOPED_MODELS` un
 * jour doit se traduire par le retrait d'une ligne ici, pas par un oubli.
 */
export const TYPES_ANCRES_SUR_LE_DOSSIER: readonly TypeComposition[] = ['DOCUMENT', 'EVALUATION'];

/** Faut-il résoudre les dossiers du périmètre avant de lire ? */
export function ancreSurLeDossier(code: CodeIndicateur): boolean {
  return TYPES_ANCRES_SUR_LE_DOSSIER.includes(COMPOSITIONS[code].type);
}

/** La population de dossiers d'où se lisent ces natures (celle des calculs). */
export function dossiersDuPerimetre(contexte: ContexteCalcul): Conditions {
  return dossiersDu(contexte, presentPendant(contexte.periode));
}

// ---------------------------------------------------------------------------
// Les statuts, en français
// ---------------------------------------------------------------------------

/*
 * Lisibles plutôt que bruts : un fichier qui dit `APPROVED` oblige son
 * lecteur à connaître l'énumération de la base, et le produit parle français
 * à l'utilisateur (convention du dépôt).
 */
const STATUT_DEMANDE: Readonly<Record<string, string>> = {
  DRAFT: 'Brouillon',
  PENDING: 'En attente',
  APPROVED: 'Accordée',
  REJECTED: 'Refusée',
  CANCELLED: 'Annulée',
};

const STATUT_EVALUATION_LISIBLE: Readonly<Record<string, string>> = {
  TODO: 'À faire',
  DRAFT: 'Brouillon',
  SUBMITTED: 'Soumise',
  FINALIZED: 'Finalisée',
  NOT_COMPLETED: 'Non réalisée',
  CANCELLED: 'Annulée',
};
