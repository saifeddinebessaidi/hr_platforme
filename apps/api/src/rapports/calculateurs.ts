import {
  JOURS_HORIZON_ALERTE,
  STATUTS_A_RENDRE,
  calculerEcheance,
  joursParPersonneCentiemes,
  libelleTranche,
  moyenneParPersonneCentiemes,
  partCentiemes,
  pourcentageDepuisScore,
  trancheDistribution,
  turnoverCentiemes,
  TRANCHES_DISTRIBUTION,
  type CalculBrut,
  type CodeIndicateur,
  type LigneBrute,
  type Periode,
} from '@hrp/shared';
import { STATUT_BASE } from '../performance/statuts';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Les neuf calculs du socle (`HRP-095`, `EXI-REP-01`).
 *
 * Quatre décisions portent ce fichier.
 *
 * **Tout est ancré sur le dossier employé** (`HRP-092`, même technique).
 * `Employee`, `LeaveRequest` et `LeaveBalanceMovement` sont dans
 * `SCOPED_MODELS` (`HRP-036`, `HRP-058`, `HRP-060`) : la portée se pose par
 * l'extension Prisma, et **aucun calcul ne filtre**. `CA-3` n'a donc pas une
 * ligne de code à lui — un manager obtient son équipe parce qu'il appelle une
 * route dont la permission est portée sur son équipe, pas parce qu'un `if`
 * l'a reconnu. `Evaluation`, délibérément hors de `SCOPED_MODELS`
 * (`HRP-081`, `HRP-089`), est lu **depuis** le dossier évalué pour la même
 * raison qu'en `HRP-092` : un `groupBy` direct n'aurait rien filtré du tout.
 *
 * **Une fonction par indicateur, dans une table totale.** La spécification
 * disait « une classe par indicateur » ; une fonction est la même chose sans
 * la cérémonie, et le `Record<CodeIndicateur, …>` fait d'un indicateur
 * déclaré mais non calculé une **erreur de compilation** — ce qu'une
 * collection de classes enregistrées à la main n'aurait pas donné.
 *
 * **Un calcul rend une valeur brute et la population qu'il a regardée**, et
 * ne masque jamais : `CA-5` est appliqué une seule fois, par le moteur
 * (`indicateurs.ts`). Un seuil recopié neuf fois aurait été oublié la
 * dixième.
 *
 * **Les présences se lisent sur les dates, jamais sur le statut.** Le statut
 * d'un dossier décrit **aujourd'hui** ; un rapport décrit une période passée,
 * et `LEFT` aurait fait disparaître des effectifs de l'an dernier toutes les
 * personnes parties depuis. Entrée et départ, eux, sont des faits datés
 * (`HRP-038` : une seule colonne porte la date prévue et la date effective).
 */

/**
 * Le resserrement, en **noms de colonnes**.
 *
 * Le contrat parle français (`departementId`), la base anglais
 * (`departmentId`) : la traduction a lieu une fois, au montage du contexte,
 * et jamais dans un calcul.
 */
export interface FiltreDossiers {
  departmentId?: string;
  siteId?: string;
  /**
   * `HRP-132` — le grade, que seul le générateur découpe. `null` désigne
   * « sans grade » : c'est le seul rattachement facultatif du dossier
   * (`HRP-036`), et un découpage qui l'omettrait ferait disparaître ces
   * personnes du total des cellules.
   */
  gradeId?: string | null;
}

export interface ContexteCalcul {
  prisma: PrismaService;
  periode: Periode;
  /**
   * Le jour du **serveur** (`HRP-096`), posé une fois pour toute la réponse.
   *
   * Les quatre alertes le lisent au lieu de relire l'horloge : deux appels à
   * `new Date()` dans la même réponse peuvent tomber de part et d'autre de
   * minuit, et le tableau de bord afficherait alors deux « aujourd'hui »
   * (`HRP-046`, `HRP-091` : le retard se calcule au serveur).
   */
  instant: string;
  /**
   * Le resserrement demandé (`HRP-096`), déjà réduit à une condition de
   * dossier — et **jamais** un élargissement : la population reste celle que
   * la portée a posée, ceci ne fait qu'y découper.
   */
  perimetre: FiltreDossiers;
  /** Les personnes du périmètre sur la période, comptées une fois par le moteur. */
  population: number;
}

export type Calculateur = (contexte: ContexteCalcul) => Promise<CalculBrut>;

/** Une date civile, telle que les colonnes `@db.Date` l'attendent. */
export function jour(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/**
 * « Présent ce jour-là » : entré au plus tard ce jour, pas encore parti.
 *
 * Écrit **une fois** : l'effectif, la répartition et les deux bornes du
 * turnover posent la même question, et deux formulations auraient divergé sur
 * le dernier jour de quelqu'un.
 */
export function presentLe(date: string) {
  const borne = jour(date);
  return {
    hireDate: { lte: borne },
    OR: [{ departureDate: null }, { departureDate: { gte: borne } }],
  };
}

/** « Présent à un moment de la période » — la population d'un agrégat. */
export function presentPendant(periode: Periode) {
  return {
    hireDate: { lte: jour(periode.fin) },
    OR: [{ departureDate: null }, { departureDate: { gte: jour(periode.debut) } }],
  };
}

/**
 * Le périmètre, posé sur une requête **de dossiers**.
 *
 * Un simple étalement : `departmentId` et `siteId` ne peuvent pas entrer en
 * conflit avec les conditions de date de `presentLe`, qui ne parlent que de
 * `hireDate` et de `departureDate`.
 */
export function dossiersDu(contexte: ContexteCalcul, conditions: object) {
  return { ...conditions, ...contexte.perimetre };
}

/**
 * Le périmètre, posé sur une requête **portée par un dossier**.
 *
 * Vide, il ne pose **rien** plutôt qu'une relation vide : `employee: {}`
 * serait une jointure demandée pour ne rien filtrer.
 */
export function parDossier(contexte: ContexteCalcul): { employee?: FiltreDossiers } {
  return Object.keys(contexte.perimetre).length === 0 ? {} : { employee: contexte.perimetre };
}

/** L'horizon d'une alerte : ce jour plus trente (`JOURS_HORIZON_ALERTE`). */
export function horizon(contexte: ContexteCalcul): Date {
  // `calculerEcheance` est la seule arithmétique de jours civils du produit
  // (`HRP-055`) : en écrire une seconde ici l'aurait fait diverger sur un
  // changement d'heure, qu'elle évite en calculant en UTC.
  return jour(calculerEcheance(contexte.instant, JOURS_HORIZON_ALERTE));
}

/**
 * Les statuts « à rendre », en valeurs de base.
 *
 * **Dérivés** de `STATUTS_A_RENDRE` (`HRP-081`) par la table de traduction
 * du module performance, jamais recopiés : un `in: ['TODO', 'DRAFT']` écrit
 * à la main aurait cessé de compter le même retard que la file du manager
 * dès qu'un statut s'y serait ajouté.
 */
export const STATUTS_A_RENDRE_SQL = STATUTS_A_RENDRE.map((statut) => STATUT_BASE[statut]);

/** La fenêtre d'une campagne retenue : sa période évaluée se termine ici. */
export function campagneDeLaPeriode(periode: Periode) {
  return { campaign: { periodEnd: { gte: jour(periode.debut), lte: jour(periode.fin) } } };
}

async function effectifLe(contexte: ContexteCalcul, date: string): Promise<number> {
  return contexte.prisma.db.employee.count({ where: dossiersDu(contexte, presentLe(date)) });
}

const effectif: Calculateur = async (contexte) => {
  const valeur = await effectifLe(contexte, contexte.periode.fin);
  return { valeur };
};

const entrees: Calculateur = async (contexte) => ({
  valeur: await contexte.prisma.db.employee.count({
    where: dossiersDu(contexte, {
      hireDate: { gte: jour(contexte.periode.debut), lte: jour(contexte.periode.fin) },
    }),
  }),
});

const sorties: Calculateur = async (contexte) => ({
  valeur: await contexte.prisma.db.employee.count({
    where: dossiersDu(contexte, {
      departureDate: { gte: jour(contexte.periode.debut), lte: jour(contexte.periode.fin) },
    }),
  }),
});

const turnover: Calculateur = async (contexte) => {
  const [departs, debut, fin] = await Promise.all([
    (await sorties(contexte)).valeur ?? 0,
    effectifLe(contexte, contexte.periode.debut),
    effectifLe(contexte, contexte.periode.fin),
  ]);

  return { valeur: turnoverCentiemes(departs, debut, fin) };
};

const repartitionDepartement: Calculateur = async (contexte) => {
  const { prisma, periode } = contexte;
  const groupes = await prisma.db.employee.groupBy({
    by: ['departmentId'],
    where: dossiersDu(contexte, presentLe(periode.fin)),
    _count: { _all: true },
  });

  const departements = await prisma.db.department.findMany({
    where: { id: { in: groupes.map((g) => g.departmentId) } },
    select: { id: true, name: true },
  });
  const nom = new Map(departements.map((d) => [d.id, d.name]));

  const series: LigneBrute[] = groupes
    .map((groupe) => ({
      cle: groupe.departmentId,
      libelle: nom.get(groupe.departmentId) ?? '—',
      population: groupe._count._all,
      valeur: groupe._count._all,
    }))
    .sort((a, b) => b.population - a.population || a.libelle.localeCompare(b.libelle, 'fr'));

  return {
    valeur: series.reduce((total, ligne) => total + ligne.population, 0),
    series,
  };
};

const absenceJours: Calculateur = async (contexte) => {
  const { prisma, periode, population } = contexte;
  /*
   * **Le premier jour de l'absence la rattache à la période**, et non son
   * chevauchement : une absence à cheval sur deux périodes serait sinon
   * comptée deux fois, et la découper demanderait de redécompter un
   * fragment, c'est-à-dire de refaire le calcul que `HRP-059` fige à la
   * soumission. Le décompte figé est pris tel quel — c'est lui qui fait foi.
   */
  const somme = await prisma.db.leaveRequest.aggregate({
    _sum: { halfDays: true },
    where: {
      status: 'APPROVED',
      startDate: { gte: jour(periode.debut), lte: jour(periode.fin) },
      ...parDossier(contexte),
    },
  });

  return { valeur: joursParPersonneCentiemes(somme._sum.halfDays ?? 0, population) };
};

const soldeMoyen: Calculateur = async (contexte) => {
  const { prisma, periode, population } = contexte;
  /*
   * Le solde **est** la somme des mouvements (`HRP-058`) : il n'y a pas de
   * compteur à lire, et c'est la raison pour laquelle une moyenne s'obtient
   * d'une seule somme plutôt que d'un solde par personne.
   */
  const somme = await prisma.db.leaveBalanceMovement.aggregate({
    _sum: { quantityHalfDays: true },
    where: { effectiveOn: { lte: jour(periode.fin) }, ...parDossier(contexte) },
  });

  return { valeur: moyenneParPersonneCentiemes(somme._sum.quantityHalfDays ?? 0, population) };
};

const completionEvaluations: Calculateur = async (contexte) => {
  const { prisma, periode } = contexte;
  const dossiers = await prisma.db.employee.findMany({
    where: dossiersDu(contexte, presentPendant(periode)),
    select: {
      evaluationsSubies: {
        where: campagneDeLaPeriode(periode),
        select: { status: true },
      },
    },
  });

  const statuts = dossiers.flatMap((d) => d.evaluationsSubies.map((e) => e.status));
  // `ANNULEE` sort du total et non du numérateur seul (`HRP-088`) : elle
  // n'avait plus d'objet, la compter en échec reprocherait un départ.
  const attendues = statuts.filter((s) => s !== 'CANCELLED');
  const finalisees = attendues.filter((s) => s === 'FINALIZED');

  return { valeur: partCentiemes(finalisees.length, attendues.length) };
};

const distributionScores: Calculateur = async (contexte) => {
  const { prisma, periode } = contexte;
  const dossiers = await prisma.db.employee.findMany({
    where: dossiersDu(contexte, presentPendant(periode)),
    select: {
      evaluationsSubies: {
        where: {
          ...campagneDeLaPeriode(periode),
          status: 'FINALIZED',
          scoreHundredths: { not: null },
        },
        select: { scoreHundredths: true, template: { select: { scaleMax: true } } },
      },
    },
  });

  const effectifs = new Array<number>(TRANCHES_DISTRIBUTION).fill(0);

  for (const dossier of dossiers) {
    for (const evaluation of dossier.evaluationsSubies) {
      if (evaluation.scoreHundredths === null) continue;
      const pourcentage = pourcentageDepuisScore(
        evaluation.scoreHundredths,
        evaluation.template.scaleMax,
      );
      const tranche = trancheDistribution(pourcentage);
      effectifs[tranche] = (effectifs[tranche] ?? 0) + 1;
    }
  }

  const series: LigneBrute[] = effectifs.map((compte, tranche) => ({
    cle: String(tranche),
    libelle: libelleTranche(tranche),
    population: compte,
    valeur: compte,
  }));

  return {
    valeur: effectifs.reduce((total, compte) => total + compte, 0),
    series,
  };
};

// ---------------------------------------------------------------------------
// Les alertes (`HRP-096`) — à ce jour, et non sur la période
// ---------------------------------------------------------------------------

/**
 * Les absences accordées qui **commencent** dans les trente prochains jours.
 *
 * Strictement postérieures à ce jour : une absence en cours n'est pas « à
 * venir », et la compter ferait sursauter devant une équipe au complet.
 */
/**
 * Les absences accordées **en cours** à ce jour — bornes incluses des deux
 * côtés : le premier et le dernier jour d'un congé sont des jours d'absence.
 */
export function absenteLe(date: string) {
  const borne = jour(date);
  // Une autorisation de quelques heures n'est pas une journée d'absence.
  return {
    status: 'APPROVED' as const,
    durationMinutes: null,
    startDate: { lte: borne },
    endDate: { gte: borne },
  };
}

const absentsAujourdhui: Calculateur = async (contexte) => ({
  valeur: await contexte.prisma.db.leaveRequest.count({
    where: { ...absenteLe(contexte.instant), ...parDossier(contexte) },
  }),
});

const absencesAVenir: Calculateur = async (contexte) => ({
  valeur: await contexte.prisma.db.leaveRequest.count({
    where: {
      status: 'APPROVED',
      durationMinutes: null,
      startDate: { gt: jour(contexte.instant), lte: horizon(contexte) },
      ...parDossier(contexte),
    },
  }),
});

/**
 * Les documents dont l'échéance tombe dans les trente jours — **ou est déjà
 * passée**.
 *
 * Un document expiré hier est exactement ce qu'on vient chercher ici : le
 * borner par le bas l'aurait fait disparaître du tableau le lendemain de son
 * expiration, c'est-à-dire au moment où il devient un problème.
 *
 * **Compté depuis le dossier**, et non par un `count` sur les documents :
 * `EmployeeDocument` n'est **pas** dans `SCOPED_MODELS` — `HRP-045` a posé
 * que c'est la **relation** qui ouvre un document, pas la portée — si bien
 * qu'un comptage direct aurait traversé le périmètre sans rien filtrer. Le
 * dossier, lui, est porté (`HRP-036`), et c'est par lui qu'on passe
 * (`HRP-092`, même technique sur les évaluations).
 */
const documentsExpirant: Calculateur = async (contexte) => {
  const dossiers = await contexte.prisma.db.employee.findMany({
    where: dossiersDu(contexte, presentPendant(contexte.periode)),
    select: {
      _count: { select: { documents: { where: { expiresOn: { lte: horizon(contexte) } } } } },
    },
  });

  return { valeur: dossiers.reduce((total, dossier) => total + dossier._count.documents, 0) };
};

/**
 * Les évaluations non rendues dont l'échéance de campagne est passée.
 *
 * La règle est celle de `HRP-081`, reprise telle quelle : **soumise n'est
 * jamais en retard** — le manager a fait sa part —, et l'échéance est
 * dépassée, pas atteinte. Les statuts à rendre sont lus dans
 * `STATUTS_A_RENDRE_SQL`, qui traduit la liste partagée : deux listes
 * auraient fini par ne pas compter le même retard que la file du manager.
 */
const evaluationsEnRetard: Calculateur = async (contexte) => {
  const dossiers = await contexte.prisma.db.employee.findMany({
    where: dossiersDu(contexte, presentPendant(contexte.periode)),
    select: {
      _count: {
        select: {
          evaluationsSubies: {
            where: {
              status: { in: STATUTS_A_RENDRE_SQL },
              campaign: { status: 'LAUNCHED', closesOn: { lt: jour(contexte.instant) } },
            },
          },
        },
      },
    },
  });

  return {
    valeur: dossiers.reduce((total, dossier) => total + dossier._count.evaluationsSubies, 0),
  };
};

/**
 * Les demandes de congé qui attendent une décision.
 *
 * **Sans borne de date** : une demande posée il y a trois mois et jamais
 * tranchée est précisément celle qu'il faut voir, et la rattacher à la
 * période l'aurait fait disparaître du tableau de bord du trimestre suivant.
 */
const demandesEnAttente: Calculateur = async (contexte) => ({
  valeur: await contexte.prisma.db.leaveRequest.count({
    where: { status: 'PENDING', ...parDossier(contexte) },
  }),
});

/**
 * La table des calculs — **totale par construction**.
 *
 * Ajouter un code au registre sans l'implémenter ici ne compile pas, et c'est
 * le seul moyen d'empêcher un indicateur déclaré de rester une promesse.
 */
export const CALCULATEURS: Readonly<Record<CodeIndicateur, Calculateur>> = {
  effectif,
  entrees,
  sorties,
  turnover,
  repartition_departement: repartitionDepartement,
  absence_jours: absenceJours,
  solde_moyen: soldeMoyen,
  completion_evaluations: completionEvaluations,
  distribution_scores: distributionScores,
  absents_aujourdhui: absentsAujourdhui,
  absences_a_venir: absencesAVenir,
  documents_expirant: documentsExpirant,
  evaluations_en_retard: evaluationsEnRetard,
  demandes_en_attente: demandesEnAttente,
};
