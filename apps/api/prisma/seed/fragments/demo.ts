import { createHash } from 'node:crypto';

import { calculerScore, noteCentiemesDepuisDemiPoints, type CritereNote } from '@hrp/shared';

import type { Prisma } from '../../../src/generated/prisma/client';
import { defineFragment } from '../runner';
import { TENANT_PRINCIPAL } from './tenants';

/**
 * Jeu de démonstration de Medina Textile : structure, dossiers, congés,
 * campagnes d'évaluation, objectifs, délégation et budgets de primes.
 *
 * **Rejouable** : chaque ligne porte un identifiant **dérivé de son nom**
 * (`idDemo`) — la clé naturelle stable que la règle des fragments exige.
 * La structure et les dossiers sont des `upsert` ; les pièces que la base
 * fige une fois écrites (mouvements de solde en ajout seul, évaluations
 * finalisées, objectifs clos, délégations) sont **écrites une fois et jamais
 * réécrites** : on les saute si elles existent, un `upsert` y heurterait les
 * déclencheurs d'immuabilité.
 *
 * Les quatre comptes du fragment `users` sont rattachés à un dossier : la
 * directrice générale (`admin@`), le responsable RH (`rh@`), le responsable
 * de production (`manager@`, sept collaborateurs directs) et une opératrice
 * de coupe de son équipe (`employe@`).
 */

const T = TENANT_PRINCIPAL;
const MODELE_EVALUATION = '01930000-0000-7000-8000-0000000e0001';

/** UUID déterministe, tiré du nom de la ligne. */
function idDemo(cle: string): string {
  const h = createHash('sha256').update(`hrp-demo:${cle}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const jour = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const instant = (iso: string): Date => new Date(iso);

// ---------------------------------------------------------------------------
// Données
// ---------------------------------------------------------------------------

const FERIES = [
  ['2026-01-01', 'Jour de l’an'],
  ['2026-01-14', 'Fête de la Révolution et de la Jeunesse'],
  ['2026-03-20', 'Fête de l’Indépendance'],
  ['2026-04-09', 'Journée des Martyrs'],
  ['2026-05-01', 'Fête du Travail'],
  ['2026-07-25', 'Fête de la République'],
  ['2026-08-13', 'Fête de la Femme'],
  ['2026-10-15', 'Fête de l’Évacuation'],
  ['2026-12-17', 'Fête de la Révolution'],
  ['2027-01-01', 'Jour de l’an'],
  ['2027-01-14', 'Fête de la Révolution et de la Jeunesse'],
  ['2027-03-20', 'Fête de l’Indépendance'],
] as const;

const SITES = [
  { code: 'TUN', name: 'Siège — Tunis', city: 'Tunis' },
  { code: 'SFX', name: 'Usine — Sfax', city: 'Sfax' },
] as const;

const DEPARTEMENTS = [
  { code: 'DG', name: 'Direction générale', responsable: 'E01' },
  { code: 'RH', name: 'Ressources humaines', responsable: 'E02' },
  { code: 'FIN', name: 'Finance', responsable: 'E04' },
  { code: 'COM', name: 'Commercial', responsable: 'E06' },
  { code: 'PROD', name: 'Production', responsable: 'E10' },
  { code: 'COUPE', name: 'Atelier de coupe', responsable: 'E12' },
] as const;

/** Deuxième et troisième niveaux : les équipes d'un département, et leurs rôles RH. */
const EQUIPES = [
  { code: 'DIR', dept: 'DG', name: 'Direction', roles: ['Directrice générale'] },
  {
    code: 'ADP',
    dept: 'RH',
    name: 'Administration du personnel',
    roles: ['Responsable des ressources humaines', 'Chargée RH'],
  },
  {
    code: 'CPT',
    dept: 'FIN',
    name: 'Comptabilité',
    roles: ['Responsable financier', 'Comptable'],
  },
  {
    code: 'VTE',
    dept: 'COM',
    name: 'Ventes',
    roles: ['Responsable commercial', 'Commercial grands comptes', 'Assistante commerciale'],
  },
  { code: 'EXP', dept: 'COM', name: 'Export', roles: ['Chargée de clientèle export'] },
  {
    code: 'FAB',
    dept: 'PROD',
    name: 'Fabrication',
    roles: ['Responsable de production', 'Couturière qualifiée'],
  },
  { code: 'MNT', dept: 'PROD', name: 'Maintenance', roles: ['Technicien de maintenance'] },
  { code: 'QUA', dept: 'PROD', name: 'Qualité', roles: ['Contrôleuse qualité'] },
  { code: 'LOG', dept: 'PROD', name: 'Logistique', roles: ['Magasinier'] },
  {
    code: 'CPE',
    dept: 'COUPE',
    name: 'Coupe',
    roles: ['Chef d’atelier coupe', 'Opératrice de coupe', 'Opérateur de coupe'],
  },
] as const;

const GRADES = [
  { code: 'G1', name: 'Opérateur', level: 1, min: 950, max: 1400 },
  { code: 'G2', name: 'Technicien', level: 2, min: 1300, max: 2100 },
  { code: 'G3', name: 'Cadre', level: 3, min: 2000, max: 3600 },
  { code: 'G4', name: 'Cadre supérieur', level: 4, min: 3500, max: 6500 },
  { code: 'G5', name: 'Direction', level: 5, min: 6000, max: 12000 },
] as const;

type Statut = 'PRE_ONBOARDING' | 'ACTIVE' | 'NOTICE';

interface DossierDemo {
  matricule: string;
  prenom: string;
  nom: string;
  courriel: string;
  poste: string;
  dept: string;
  site: string;
  grade: string;
  manager: string | null;
  embauche: string;
  salaire: number;
  statut?: Statut;
  depart?: string;
  compte?: string;
}

/** Ordre d'écriture = ordre hiérarchique : un manager existe avant ses collaborateurs. */
const DOSSIERS: readonly DossierDemo[] = [
  {
    matricule: 'E01',
    prenom: 'Leïla',
    nom: 'Ben Salah',
    courriel: 'leila.bensalah',
    poste: 'Directrice générale',
    dept: 'DG',
    site: 'TUN',
    grade: 'G5',
    manager: null,
    embauche: '2015-03-02',
    salaire: 11000,
    compte: 'admin@medina-textile.tn',
  },
  {
    matricule: 'E02',
    prenom: 'Sami',
    nom: 'Trabelsi',
    courriel: 'sami.trabelsi',
    poste: 'Responsable des ressources humaines',
    dept: 'RH',
    site: 'TUN',
    grade: 'G4',
    manager: 'E01',
    embauche: '2017-09-04',
    salaire: 5200,
    compte: 'rh@medina-textile.tn',
  },
  {
    matricule: 'E03',
    prenom: 'Nadia',
    nom: 'Mansouri',
    courriel: 'nadia.mansouri',
    poste: 'Chargée RH',
    dept: 'RH',
    site: 'TUN',
    grade: 'G3',
    manager: 'E02',
    embauche: '2021-02-15',
    salaire: 2600,
  },
  {
    matricule: 'E04',
    prenom: 'Hichem',
    nom: 'Bouazizi',
    courriel: 'hichem.bouazizi',
    poste: 'Responsable financier',
    dept: 'FIN',
    site: 'TUN',
    grade: 'G4',
    manager: 'E01',
    embauche: '2016-06-01',
    salaire: 5600,
  },
  {
    matricule: 'E05',
    prenom: 'Rania',
    nom: 'Chaabane',
    courriel: 'rania.chaabane',
    poste: 'Comptable',
    dept: 'FIN',
    site: 'TUN',
    grade: 'G3',
    manager: 'E04',
    embauche: '2020-01-06',
    salaire: 2400,
  },
  {
    matricule: 'E06',
    prenom: 'Youssef',
    nom: 'Hammami',
    courriel: 'youssef.hammami',
    poste: 'Responsable commercial',
    dept: 'COM',
    site: 'TUN',
    grade: 'G4',
    manager: 'E01',
    embauche: '2018-04-16',
    salaire: 4900,
  },
  {
    matricule: 'E07',
    prenom: 'Ines',
    nom: 'Khelifi',
    courriel: 'ines.khelifi',
    poste: 'Chargée de clientèle export',
    dept: 'COM',
    site: 'TUN',
    grade: 'G3',
    manager: 'E06',
    embauche: '2022-03-01',
    salaire: 2300,
  },
  {
    matricule: 'E08',
    prenom: 'Mehdi',
    nom: 'Ayari',
    courriel: 'mehdi.ayari',
    poste: 'Commercial grands comptes',
    dept: 'COM',
    site: 'TUN',
    grade: 'G3',
    manager: 'E06',
    embauche: '2019-10-07',
    salaire: 2700,
  },
  {
    matricule: 'E09',
    prenom: 'Salma',
    nom: 'Belhaj',
    courriel: 'salma.belhaj',
    poste: 'Assistante commerciale',
    dept: 'COM',
    site: 'TUN',
    grade: 'G2',
    manager: 'E06',
    embauche: '2021-11-02',
    salaire: 1500,
    statut: 'NOTICE',
    depart: '2027-01-29',
  },
  {
    matricule: 'E10',
    prenom: 'Karim',
    nom: 'Jaziri',
    courriel: 'karim.jaziri',
    poste: 'Responsable de production',
    dept: 'PROD',
    site: 'SFX',
    grade: 'G4',
    manager: 'E01',
    embauche: '2016-01-11',
    salaire: 5000,
    compte: 'manager@medina-textile.tn',
  },
  {
    matricule: 'E11',
    prenom: 'Amira',
    nom: 'Gharbi',
    courriel: 'amira.gharbi',
    poste: 'Opératrice de coupe',
    dept: 'COUPE',
    site: 'SFX',
    grade: 'G1',
    manager: 'E10',
    embauche: '2020-05-04',
    salaire: 1250,
    compte: 'employe@medina-textile.tn',
  },
  {
    matricule: 'E12',
    prenom: 'Walid',
    nom: 'Saidi',
    courriel: 'walid.saidi',
    poste: 'Chef d’atelier coupe',
    dept: 'COUPE',
    site: 'SFX',
    grade: 'G2',
    manager: 'E10',
    embauche: '2017-02-20',
    salaire: 1950,
  },
  {
    matricule: 'E13',
    prenom: 'Fatma',
    nom: 'Riahi',
    courriel: 'fatma.riahi',
    poste: 'Couturière qualifiée',
    dept: 'PROD',
    site: 'SFX',
    grade: 'G1',
    manager: 'E10',
    embauche: '2018-09-03',
    salaire: 1300,
  },
  {
    matricule: 'E14',
    prenom: 'Anis',
    nom: 'Dridi',
    courriel: 'anis.dridi',
    poste: 'Technicien de maintenance',
    dept: 'PROD',
    site: 'SFX',
    grade: 'G2',
    manager: 'E10',
    embauche: '2019-03-18',
    salaire: 1700,
  },
  {
    matricule: 'E15',
    prenom: 'Sonia',
    nom: 'Mejri',
    courriel: 'sonia.mejri',
    poste: 'Contrôleuse qualité',
    dept: 'PROD',
    site: 'SFX',
    grade: 'G2',
    manager: 'E10',
    embauche: '2021-07-05',
    salaire: 1600,
  },
  {
    matricule: 'E16',
    prenom: 'Bilel',
    nom: 'Hamdi',
    courriel: 'bilel.hamdi',
    poste: 'Opérateur de coupe',
    dept: 'COUPE',
    site: 'SFX',
    grade: 'G1',
    manager: 'E10',
    embauche: '2022-01-10',
    salaire: 1150,
  },
  {
    matricule: 'E17',
    prenom: 'Khaled',
    nom: 'Mabrouk',
    courriel: 'khaled.mabrouk',
    poste: 'Magasinier',
    dept: 'PROD',
    site: 'SFX',
    grade: 'G1',
    manager: 'E10',
    embauche: '2023-04-03',
    salaire: 1100,
  },
  {
    matricule: 'E18',
    prenom: 'Hela',
    nom: 'Zouari',
    courriel: 'hela.zouari',
    poste: 'Opératrice de coupe',
    dept: 'COUPE',
    site: 'SFX',
    grade: 'G1',
    manager: 'E12',
    embauche: '2023-09-11',
    salaire: 1050,
  },
  {
    matricule: 'E19',
    prenom: 'Mariem',
    nom: 'Jlassi',
    courriel: 'mariem.jlassi',
    poste: 'Opératrice de coupe',
    dept: 'COUPE',
    site: 'SFX',
    grade: 'G1',
    manager: 'E12',
    embauche: '2026-09-01',
    salaire: 1000,
  },
  {
    matricule: 'E20',
    prenom: 'Omar',
    nom: 'Ferchichi',
    courriel: 'omar.ferchichi',
    poste: 'Opérateur de coupe',
    dept: 'COUPE',
    site: 'SFX',
    grade: 'G1',
    manager: 'E12',
    embauche: '2027-01-04',
    salaire: 1000,
    statut: 'PRE_ONBOARDING',
  },
];

const TYPES_CONGE = [
  {
    code: 'CP',
    nature: 'CONGE',
    name: 'Congé payé',
    color: '#2563eb',
    deductsBalance: true,
    requiresProof: false,
    carryOver: true,
    carryOverCapHalfDays: 20,
    noticeDays: 3,
    allowsWaiver: true,
    allowsBackdated: false,
  },
  {
    code: 'MALADIE',
    nature: 'MALADIE',
    annualCapHalfDays: 60,
    name: 'Congé maladie',
    color: '#dc2626',
    deductsBalance: false,
    requiresProof: true,
    carryOver: false,
    carryOverCapHalfDays: null,
    noticeDays: 0,
    allowsWaiver: false,
    allowsBackdated: true,
  },
  {
    code: 'AUTORISATION',
    nature: 'AUTORISATION',
    name: 'Autorisation',
    color: '#d97706',
    deductsBalance: false,
    requiresProof: false,
    carryOver: false,
    carryOverCapHalfDays: null,
    dailyCapMinutes: 120,
    slotMinutes: 30,
    noticeDays: 0,
    allowsWaiver: false,
    allowsBackdated: false,
  },
  {
    code: 'SANS_SOLDE',
    nature: 'AUTRE',
    name: 'Congé sans solde',
    color: '#6b7280',
    deductsBalance: false,
    requiresProof: false,
    carryOver: false,
    carryOverCapHalfDays: null,
    noticeDays: 15,
    allowsWaiver: true,
    allowsBackdated: false,
  },
] as const;

/** Deux jours par mois (convention d'entreprise), en demi-journées. */
const ACQUISITION_MENSUELLE = 4;
/** Reliquat reporté de 2025, pour les dossiers présents avant 2026. */
const REPORT_2025 = 10;

type StatutDemande = 'PENDING' | 'APPROVED' | 'REJECTED';

interface DemandeDemo {
  cle: string;
  dossier: string;
  type: 'CP' | 'MALADIE';
  du: string;
  au: string;
  statut: StatutDemande;
  soumise: string;
  /** Compte valideur ; `null` = confiée aux RH (population, `HRP-063`). */
  valideur: string | null;
  decidee?: string;
  motifRefus?: string;
  motif?: string;
}

const MANAGER = 'manager@medina-textile.tn';
const RH = 'rh@medina-textile.tn';
const ADMIN = 'admin@medina-textile.tn';

const DEMANDES: readonly DemandeDemo[] = [
  {
    cle: 'amira-noel',
    dossier: 'E11',
    type: 'CP',
    du: '2026-12-21',
    au: '2026-12-24',
    statut: 'PENDING',
    soumise: '2026-12-07T09:12:00Z',
    valideur: MANAGER,
    motif: 'Fêtes de fin d’année en famille.',
  },
  {
    cle: 'fatma-janvier',
    dossier: 'E13',
    type: 'CP',
    du: '2027-01-11',
    au: '2027-01-15',
    statut: 'PENDING',
    soumise: '2026-12-02T14:30:00Z',
    valideur: MANAGER,
  },
  {
    cle: 'anis-fin-annee',
    dossier: 'E14',
    type: 'CP',
    du: '2026-12-28',
    au: '2026-12-31',
    statut: 'PENDING',
    soumise: '2026-12-08T08:05:00Z',
    valideur: MANAGER,
  },
  {
    cle: 'ines-janvier',
    dossier: 'E07',
    type: 'CP',
    du: '2027-01-04',
    au: '2027-01-08',
    statut: 'PENDING',
    soumise: '2026-12-04T10:00:00Z',
    valideur: null,
  },
  {
    cle: 'amira-aout',
    dossier: 'E11',
    type: 'CP',
    du: '2026-08-17',
    au: '2026-08-21',
    statut: 'APPROVED',
    soumise: '2026-07-20T08:00:00Z',
    valideur: MANAGER,
    decidee: '2026-07-21T16:40:00Z',
  },
  {
    cle: 'sonia-decembre',
    dossier: 'E15',
    type: 'CP',
    du: '2026-12-14',
    au: '2026-12-16',
    statut: 'APPROVED',
    soumise: '2026-11-24T11:20:00Z',
    valideur: MANAGER,
    decidee: '2026-11-25T09:02:00Z',
  },
  {
    cle: 'nadia-octobre',
    dossier: 'E03',
    type: 'CP',
    du: '2026-10-19',
    au: '2026-10-23',
    statut: 'APPROVED',
    soumise: '2026-09-28T13:00:00Z',
    valideur: RH,
    decidee: '2026-09-29T10:15:00Z',
  },
  {
    cle: 'rania-juillet',
    dossier: 'E05',
    type: 'CP',
    du: '2026-07-27',
    au: '2026-08-07',
    statut: 'APPROVED',
    soumise: '2026-06-15T09:00:00Z',
    valideur: null,
    decidee: '2026-06-16T15:30:00Z',
  },
  {
    cle: 'walid-maladie',
    dossier: 'E12',
    type: 'MALADIE',
    du: '2026-11-09',
    au: '2026-11-10',
    statut: 'APPROVED',
    soumise: '2026-11-09T07:30:00Z',
    valideur: MANAGER,
    decidee: '2026-11-09T09:00:00Z',
  },
  {
    cle: 'bilel-inventaire',
    dossier: 'E16',
    type: 'CP',
    du: '2026-12-28',
    au: '2026-12-31',
    statut: 'REJECTED',
    soumise: '2026-11-30T15:45:00Z',
    valideur: MANAGER,
    decidee: '2026-12-01T08:30:00Z',
    motifRefus:
      'Inventaire annuel de l’atelier la dernière semaine de décembre : présence de l’équipe de coupe indispensable. Merci de reposer à partir du 4 janvier.',
  },
];

interface CampagneDemo {
  cle: string;
  name: string;
  description: string;
  status: 'LAUNCHED' | 'CLOSED';
  periodStart: string;
  periodEnd: string;
  opensOn: string;
  closesOn: string;
  launchedAt: string;
  closedAt?: string;
  ancienneteMinMois: number;
}

const CAMPAGNES: readonly CampagneDemo[] = [
  {
    cle: 'annuel-2025',
    name: 'Entretiens annuels 2025',
    description: 'Évaluation de l’année 2025 par le manager direct.',
    status: 'CLOSED',
    periodStart: '2025-01-01',
    periodEnd: '2025-12-31',
    opensOn: '2026-01-05',
    closesOn: '2026-02-27',
    launchedAt: '2026-01-05T08:00:00Z',
    closedAt: '2026-03-02T17:00:00Z',
    ancienneteMinMois: 6,
  },
  {
    cle: 'annuel-2026',
    name: 'Entretiens annuels 2026',
    description: 'Évaluation de l’année 2026 par le manager direct. Échéance : 15 janvier 2027.',
    status: 'LAUNCHED',
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    opensOn: '2026-11-16',
    closesOn: '2027-01-15',
    launchedAt: '2026-11-16T08:00:00Z',
    ancienneteMinMois: 3,
  },
];

type StatutEval = 'TODO' | 'DRAFT' | 'SUBMITTED' | 'FINALIZED';

/** Notes en demi-points (échelle entière 1–5 : 2, 4, 6, 8, 10), par critère. */
const NOTES: Record<string, readonly number[]> = {
  E02: [8, 8, 6, 8],
  E03: [6, 8, 8, 6],
  E04: [8, 6, 6, 10],
  E05: [6, 6, 8, 8],
  E06: [8, 6, 8, 6],
  E07: [6, 6, 6, 8],
  E08: [10, 8, 6, 6],
  E09: [6, 4, 6, 6],
  E10: [8, 8, 8, 6],
  E11: [8, 6, 8, 8],
  E12: [8, 8, 10, 6],
  E13: [6, 6, 8, 6],
  E14: [6, 8, 6, 4],
  E15: [8, 8, 6, 8],
  E16: [4, 6, 6, 6],
  E17: [6, 6, 6, 8],
  E18: [6, 4, 8, 6],
};

/** Campagne en cours : l'équipe de `manager@` montre tous les états. */
const ETAT_2026: Record<string, StatutEval> = {
  E02: 'SUBMITTED',
  E03: 'DRAFT',
  E04: 'TODO',
  E05: 'SUBMITTED',
  E06: 'DRAFT',
  E07: 'TODO',
  E08: 'SUBMITTED',
  E09: 'TODO',
  E10: 'TODO',
  E11: 'SUBMITTED',
  E12: 'DRAFT',
  E13: 'TODO',
  E14: 'SUBMITTED',
  E15: 'DRAFT',
  E16: 'TODO',
  E17: 'TODO',
  E18: 'TODO',
};

interface ObjectifDemo {
  cle: string;
  dossier: string;
  auteur: string;
  title: string;
  description: string;
  successCriterion: string;
  dueOn: string;
  weight?: number;
  jalons: readonly { label: string; dueOn: string; atteintLe?: string }[];
  suivis: readonly {
    auteur: string;
    progression: number | null;
    commentaire?: string;
    le: string;
  }[];
  issue?: { status: 'ATTEINT' | 'NON_ATTEINT'; le: string };
}

const OBJECTIFS: readonly ObjectifDemo[] = [
  {
    cle: 'amira-chutes',
    dossier: 'E11',
    auteur: MANAGER,
    title: 'Réduire les chutes de tissu à la coupe',
    description: 'Optimiser le placement des patrons sur la table de coupe numéro 2.',
    successCriterion:
      'Taux de chutes inférieur à 8 % sur trois mois consécutifs (12 % aujourd’hui).',
    dueOn: '2027-03-31',
    weight: 6000,
    jalons: [
      {
        label: 'Mesurer le taux de chutes actuel par référence',
        dueOn: '2026-10-15',
        atteintLe: '2026-10-12',
      },
      { label: 'Tester le logiciel de placement sur deux références', dueOn: '2026-12-01' },
      { label: 'Généraliser à toute la collection printemps', dueOn: '2027-02-15' },
    ],
    suivis: [
      {
        auteur: MANAGER,
        progression: 20,
        commentaire: 'Mesure faite : 12,4 % en moyenne, avec un pic sur les vestes.',
        le: '2026-10-14T10:00:00Z',
      },
      {
        auteur: 'employe@medina-textile.tn',
        progression: 35,
        commentaire: 'Premier essai du logiciel concluant sur la référence VST-204.',
        le: '2026-11-20T15:30:00Z',
      },
    ],
  },
  {
    cle: 'amira-polyvalence',
    dossier: 'E11',
    auteur: MANAGER,
    title: 'Devenir polyvalente sur la coupe automatique',
    description:
      'Prendre en main la machine de coupe automatique en binôme avec le chef d’atelier.',
    successCriterion: 'Conduire seule une série complète de coupe automatique sans reprise.',
    dueOn: '2027-06-30',
    weight: 4000,
    jalons: [
      { label: 'Formation constructeur (2 jours)', dueOn: '2027-01-29' },
      { label: 'Série accompagnée par le chef d’atelier', dueOn: '2027-04-30' },
    ],
    suivis: [],
  },
  {
    cle: 'walid-formation',
    dossier: 'E12',
    auteur: MANAGER,
    title: 'Former deux opérateurs à la coupe laser',
    description:
      'Transmettre la conduite de la coupe laser pour ne plus en être le seul titulaire.',
    successCriterion: 'Deux opérateurs habilités et autonomes sur la coupe laser.',
    dueOn: '2026-11-30',
    jalons: [
      { label: 'Rédiger le mode opératoire', dueOn: '2026-07-31', atteintLe: '2026-07-24' },
      { label: 'Première habilitation', dueOn: '2026-09-30', atteintLe: '2026-09-25' },
      { label: 'Seconde habilitation', dueOn: '2026-11-30', atteintLe: '2026-11-18' },
    ],
    suivis: [
      {
        auteur: MANAGER,
        progression: 50,
        commentaire: 'Hela habilitée.',
        le: '2026-09-26T09:00:00Z',
      },
      {
        auteur: MANAGER,
        progression: 100,
        commentaire: 'Bilel habilité à son tour.',
        le: '2026-11-19T09:00:00Z',
      },
    ],
    issue: { status: 'ATTEINT', le: '2026-11-20T10:00:00Z' },
  },
  {
    cle: 'fatma-retouches',
    dossier: 'E13',
    auteur: MANAGER,
    title: 'Diminuer les retouches en contrôle qualité',
    description: 'Fiabiliser l’assemblage des cols et poignets.',
    successCriterion: 'Retouches en contrôle qualité réduites de 15 % par rapport à 2025.',
    dueOn: '2026-12-31',
    jalons: [
      {
        label: 'Analyse des causes avec le contrôle qualité',
        dueOn: '2026-09-30',
        atteintLe: '2026-10-02',
      },
      { label: 'Bilan de fin d’année', dueOn: '2026-12-31' },
    ],
    suivis: [
      {
        auteur: MANAGER,
        progression: 60,
        commentaire: 'Baisse de 9 % à fin novembre.',
        le: '2026-12-01T11:00:00Z',
      },
    ],
  },
  {
    cle: 'nadia-dematerialisation',
    dossier: 'E03',
    auteur: RH,
    title: 'Dématérialiser les dossiers du personnel',
    description: 'Numériser et classer les pièces des dossiers papier de l’usine de Sfax.',
    successCriterion: 'Cent pour cent des dossiers de Sfax disponibles dans la plateforme.',
    dueOn: '2027-04-30',
    jalons: [
      { label: 'Inventaire des dossiers papier', dueOn: '2026-11-30', atteintLe: '2026-11-27' },
      { label: 'Numérisation de l’atelier de coupe', dueOn: '2027-02-28' },
    ],
    suivis: [{ auteur: RH, progression: 25, le: '2026-11-28T16:00:00Z' }],
  },
];

/** Enveloppes 2026, en centimes de dinar (`HRP-119`). */
const BUDGETS = [
  { dept: 'PROD', montant: 2_400_000, consolidation: 'CONSOLIDE' },
  { dept: 'COUPE', montant: 900_000, consolidation: 'PROPRE' },
  { dept: 'COM', montant: 1_500_000, consolidation: 'PROPRE' },
  { dept: 'FIN', montant: 600_000, consolidation: 'PROPRE' },
  { dept: 'RH', montant: 500_000, consolidation: 'PROPRE' },
] as const;

/** `manager@` délègue ses validations de congés à `rh@` jusqu'à la fin de l'année. */
const DELEGATION = { du: '2026-12-07', au: '2026-12-31', delegant: MANAGER, delegataire: RH };

const DATA = {
  feries: FERIES,
  sites: SITES,
  departements: DEPARTEMENTS,
  equipes: EQUIPES,
  grades: GRADES,
  dossiers: DOSSIERS,
  types: TYPES_CONGE,
  acquisition: ACQUISITION_MENSUELLE,
  report: REPORT_2025,
  demandes: DEMANDES,
  campagnes: CAMPAGNES,
  notes: NOTES,
  etat2026: ETAT_2026,
  objectifs: OBJECTIFS,
  budgets: BUDGETS,
  delegation: DELEGATION,
};

// ---------------------------------------------------------------------------
// Calculs
// ---------------------------------------------------------------------------

/** Demi-journées ouvrées entre deux dates incluses, hors week-end et fériés. */
function demiJourneesOuvrees(du: string, au: string, feries: ReadonlySet<string>): number {
  let total = 0;
  for (let d = jour(du); d <= jour(au); d = new Date(d.getTime() + 86_400_000)) {
    const iso = d.toISOString().slice(0, 10);
    const jourSemaine = d.getUTCDay();
    if (jourSemaine !== 0 && jourSemaine !== 6 && !feries.has(iso)) total += 2;
  }
  return total;
}

function moisRevolus(depuis: string, au: string): number {
  const [a1, m1, j1] = depuis.split('-').map(Number) as [number, number, number];
  const [a2, m2, j2] = au.split('-').map(Number) as [number, number, number];
  return (a2 - a1) * 12 + (m2 - m1) - (j2 < j1 ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Fragment
// ---------------------------------------------------------------------------

export const demoFragment = defineFragment({
  key: 'demo-medina',
  label: 'Démonstration Medina Textile (structure, dossiers, congés, évaluations)',
  data: DATA,
  apply: async (prisma, data) => {
    const comptes = new Map(
      (
        await prisma.user.findMany({
          where: { tenantId: T, email: { in: [ADMIN, RH, MANAGER, 'employe@medina-textile.tn'] } },
          select: { id: true, email: true },
        })
      ).map((u) => [u.email, u.id]),
    );
    const compte = (email: string): string => {
      const id = comptes.get(email);
      if (!id) throw new Error(`Compte de démonstration introuvable : ${email}`);
      return id;
    };

    // --- Structure ---------------------------------------------------------
    const calendrierId = idDemo('calendrier:TN');
    await prisma.holidayCalendar.upsert({
      where: { id: calendrierId },
      update: {},
      create: {
        id: calendrierId,
        tenantId: T,
        code: 'TN',
        name: 'Tunisie — jours fériés civils',
        country: 'TN',
      },
    });
    for (const [date, label] of data.feries) {
      await prisma.holiday.upsert({
        where: {
          tenantId_calendarId_date: { tenantId: T, calendarId: calendrierId, date: jour(date) },
        },
        update: {},
        create: { tenantId: T, calendarId: calendrierId, date: jour(date), label },
      });
    }

    const site = new Map<string, string>();
    for (const s of data.sites) {
      const id = idDemo(`site:${s.code}`);
      site.set(s.code, id);
      await prisma.site.upsert({
        where: { id },
        update: {},
        create: {
          id,
          tenantId: T,
          code: s.code,
          name: s.name,
          country: 'TN',
          city: s.city,
          timeZone: 'Africa/Tunis',
          holidayCalendarId: calendrierId,
        },
      });
    }

    const dept = new Map<string, string>();
    for (const d of data.departements) {
      const id = idDemo(`departement:${d.code}`);
      dept.set(d.code, id);
      await prisma.department.upsert({
        where: { id },
        update: {},
        create: { id, tenantId: T, code: d.code, name: d.name },
      });
    }

    const equipe = new Map<string, string>();
    const role = new Map<string, string>();
    for (const e of data.equipes) {
      const id = idDemo(`equipe:${e.code}`);
      await prisma.team.upsert({
        where: { id },
        update: {},
        create: { id, tenantId: T, departmentId: dept.get(e.dept)!, code: e.code, name: e.name },
      });
      for (const [rang, name] of e.roles.entries()) {
        const roleId = idDemo(`role:${e.code}:${name}`);
        equipe.set(name, id);
        role.set(name, roleId);
        await prisma.jobRole.upsert({
          where: { id: roleId },
          update: {},
          create: {
            id: roleId,
            tenantId: T,
            teamId: id,
            code: `${e.code}-${String(rang + 1).padStart(2, '0')}`,
            name,
          },
        });
      }
    }

    const grade = new Map<string, string>();
    for (const g of data.grades) {
      const id = idDemo(`grade:${g.code}`);
      grade.set(g.code, id);
      await prisma.grade.upsert({
        where: { id },
        update: {},
        create: {
          id,
          tenantId: T,
          code: g.code,
          name: g.name,
          level: g.level,
          salaryMin: g.min,
          salaryMax: g.max,
        },
      });
    }

    // --- Dossiers ----------------------------------------------------------
    const dossier = new Map<string, string>();
    for (const d of data.dossiers) {
      const id = idDemo(`employe:${d.matricule}`);
      dossier.set(d.matricule, id);
      await prisma.employee.upsert({
        where: { id },
        update: {},
        create: {
          id,
          tenantId: T,
          employeeNumber: d.matricule,
          firstName: d.prenom,
          lastName: d.nom,
          workEmail: `${d.courriel}@medina-textile.tn`,
          jobTitle: d.poste,
          teamId: equipe.get(d.poste)!,
          jobRoleId: role.get(d.poste)!,
          weeklyHours: 40,
          departmentId: dept.get(d.dept)!,
          siteId: site.get(d.site)!,
          gradeId: grade.get(d.grade)!,
          managerId: d.manager ? dossier.get(d.manager)! : null,
          userId: d.compte ? compte(d.compte) : null,
          status: d.statut ?? 'ACTIVE',
          hireDate: jour(d.embauche),
          departureDate: d.depart ? jour(d.depart) : null,
          country: 'TN',
          city: d.site === 'TUN' ? 'Tunis' : 'Sfax',
        },
      });
      // Dossiers semés avant les équipes : complétés, sans toucher au reste.
      await prisma.employee.updateMany({
        where: { id, teamId: null, departmentId: dept.get(d.dept)!, jobTitle: d.poste },
        data: { teamId: equipe.get(d.poste)!, jobRoleId: role.get(d.poste)! },
      });
      await prisma.employeeSalary.upsert({
        where: { employeeId: id },
        update: {},
        create: {
          tenantId: T,
          employeeId: id,
          amount: d.salaire,
          currency: 'TND',
          effectiveFrom: jour(d.embauche),
        },
      });
    }
    for (const d of data.departements) {
      await prisma.department.update({
        where: { id: dept.get(d.code)! },
        data: { managerEmployeeId: dossier.get(d.responsable)! },
      });
    }

    // --- Congés : types, règle, soldes, demandes ----------------------------
    const typeConge = new Map<string, string>();
    for (const t of data.types) {
      const id = idDemo(`type-conge:${t.code}`);
      typeConge.set(t.code, id);
      await prisma.leaveType.upsert({
        where: { id },
        update: {},
        create: { id, tenantId: T, ...t },
      });
    }
    const cp = typeConge.get('CP')!;
    const regleId = idDemo('regle:CP:TOUS:1');
    if (!(await prisma.leaveAccrualRule.findUnique({ where: { id: regleId } }))) {
      await prisma.leaveAccrualRule.create({
        data: {
          id: regleId,
          tenantId: T,
          leaveTypeId: cp,
          target: 'TOUS',
          mode: 'MENSUEL',
          valueHalfDays: data.acquisition,
          version: 1,
          effectiveFrom: jour('2026-01-01'),
        },
      });
    }

    // Les acquisitions portent la même clé de période que la tâche de
    // `HRP-058` (`YYYY-MM`) : elle les reconnaîtra et ne les doublera pas.
    const mouvements: Prisma.LeaveBalanceMovementCreateManyInput[] = [];
    for (const d of data.dossiers) {
      if ((d.statut ?? 'ACTIVE') === 'PRE_ONBOARDING') continue;
      const employeeId = dossier.get(d.matricule)!;
      if (d.embauche < '2026-01-01') {
        mouvements.push({
          id: idDemo(`report:${d.matricule}:2025`),
          tenantId: T,
          employeeId,
          leaveTypeId: cp,
          nature: 'REPORT',
          quantityHalfDays: data.report,
          effectiveOn: jour('2026-01-01'),
        });
      }
      for (let mois = 1; mois <= 12; mois += 1) {
        const periode = `2026-${String(mois).padStart(2, '0')}`;
        if (d.embauche.slice(0, 7) > periode) continue;
        mouvements.push({
          id: idDemo(`acquisition:${d.matricule}:${periode}`),
          tenantId: T,
          employeeId,
          leaveTypeId: cp,
          nature: 'ACQUISITION',
          quantityHalfDays: data.acquisition,
          effectiveOn: jour(`${periode}-01`),
          period: periode,
        });
      }
    }

    const feries = new Set(data.feries.map(([date]) => date));
    for (const dem of data.demandes) {
      const id = idDemo(`demande:${dem.cle}`);
      if (await prisma.leaveRequest.findUnique({ where: { id }, select: { id: true } })) continue;
      const employeeId = dossier.get(dem.dossier)!;
      const leaveTypeId = typeConge.get(dem.type)!;
      const halfDays = demiJourneesOuvrees(dem.du, dem.au, feries);
      const decideur = dem.decidee ? compte(dem.valideur ?? RH) : null;
      await prisma.leaveRequest.create({
        data: {
          id,
          tenantId: T,
          employeeId,
          leaveTypeId,
          startDate: jour(dem.du),
          endDate: jour(dem.au),
          halfDays,
          status: dem.statut,
          reason: dem.motif ?? null,
          approverSource: dem.valideur ? 'MANAGER' : 'HR',
          approverUserId: dem.valideur ? compte(dem.valideur) : null,
          submittedAt: instant(dem.soumise),
          decidedAt: dem.decidee ? instant(dem.decidee) : null,
          decidedByUserId: decideur,
          decisionReason: dem.motifRefus ?? null,
        },
      });

      // Un type qui ne décompte pas n'écrit aucun mouvement (`HRP-058`).
      if (!data.types.find((t) => t.code === dem.type)!.deductsBalance) continue;
      const base = { tenantId: T, employeeId, leaveTypeId, requestId: id };
      const soumission = jour(dem.soumise.slice(0, 10));
      mouvements.push({
        ...base,
        id: idDemo(`reservation:${dem.cle}`),
        nature: 'RESERVATION',
        quantityHalfDays: -halfDays,
        effectiveOn: soumission,
      });
      if (dem.statut !== 'PENDING') {
        const decision = jour(dem.decidee!.slice(0, 10));
        mouvements.push({
          ...base,
          id: idDemo(`liberation:${dem.cle}`),
          nature: 'LIBERATION',
          quantityHalfDays: halfDays,
          effectiveOn: decision,
          actorUserId: decideur,
        });
        if (dem.statut === 'APPROVED') {
          mouvements.push({
            ...base,
            id: idDemo(`prise:${dem.cle}`),
            nature: 'PRISE',
            quantityHalfDays: -halfDays,
            effectiveOn: jour(dem.du),
            actorUserId: decideur,
          });
        }
      }
    }
    // Table en ajout seul : `skipDuplicates` (ON CONFLICT DO NOTHING) n'écrit
    // jamais par-dessus une ligne existante.
    await prisma.leaveBalanceMovement.createMany({ data: mouvements, skipDuplicates: true });

    // --- Évaluations -------------------------------------------------------
    const modele = await prisma.evaluationTemplate.findUniqueOrThrow({
      where: { id: MODELE_EVALUATION },
      select: {
        id: true,
        name: true,
        version: true,
        scaleMin: true,
        scaleMax: true,
        scaleStep: true,
        criteria: {
          orderBy: { position: 'asc' },
          select: { id: true, label: true, weight: true, required: true },
        },
      },
    });

    for (const c of data.campagnes) {
      const campagneId = idDemo(`campagne:${c.cle}`);
      if (
        !(await prisma.evaluationCampaign.findUnique({
          where: { id: campagneId },
          select: { id: true },
        }))
      ) {
        await prisma.evaluationCampaign.create({
          data: {
            id: campagneId,
            tenantId: T,
            name: c.name,
            description: c.description,
            status: c.status,
            templateId: modele.id,
            periodStart: jour(c.periodStart),
            periodEnd: jour(c.periodEnd),
            opensOn: jour(c.opensOn),
            closesOn: jour(c.closesOn),
            eligibility: {
              departementIds: [],
              siteIds: [],
              ancienneteMinMois: c.ancienneteMinMois,
              statuts: c.status === 'CLOSED' ? ['ACTIVE'] : ['ACTIVE', 'NOTICE'],
            },
            launchedAt: instant(c.launchedAt),
            closedAt: c.closedAt ? instant(c.closedAt) : null,
          },
        });
      }

      const lancement = c.launchedAt.slice(0, 10);
      for (const d of data.dossiers) {
        if (!d.manager || (d.statut ?? 'ACTIVE') === 'PRE_ONBOARDING') continue;
        if (c.status === 'CLOSED' && d.statut === 'NOTICE') continue;
        if (moisRevolus(d.embauche, lancement) < c.ancienneteMinMois) continue;
        const notes = data.notes[d.matricule];
        if (!notes) continue;

        const evaluationId = idDemo(`evaluation:${c.cle}:${d.matricule}`);
        if (
          await prisma.evaluation.findUnique({ where: { id: evaluationId }, select: { id: true } })
        )
          continue;

        const statut: StatutEval =
          c.status === 'CLOSED' ? 'FINALIZED' : (data.etat2026[d.matricule] ?? 'TODO');
        const evaluateurId = dossier.get(d.manager)!;
        // Un brouillon n'a noté que la moitié de la grille.
        const notees = statut === 'TODO' ? 0 : statut === 'DRAFT' ? 2 : modele.criteria.length;
        // Un an plus tard, l'autonomie progresse d'un palier : l'historique
        // (`HRP-094`) a quelque chose à comparer.
        const notesRetenues =
          c.status === 'CLOSED' ? notes : notes.map((n, i) => (i === 1 ? Math.min(10, n + 2) : n));

        await prisma.evaluation.create({
          data: {
            id: evaluationId,
            tenantId: T,
            campaignId: campagneId,
            employeeId: dossier.get(d.matricule)!,
            evaluatorId: evaluateurId,
            lastEditorId: notees > 0 ? evaluateurId : null,
            templateId: modele.id,
            status: statut === 'FINALIZED' ? 'DRAFT' : statut === 'SUBMITTED' ? 'DRAFT' : statut,
            strengths:
              notees === modele.criteria.length
                ? `${d.prenom} est fiable et apprécié(e) de l’équipe.`
                : null,
            improvements:
              notees === modele.criteria.length
                ? 'Gagner en anticipation sur les pics de charge.'
                : null,
          },
        });
        if (notees > 0) {
          await prisma.evaluationAnswer.createMany({
            data: modele.criteria.slice(0, notees).map((critere, i) => ({
              tenantId: T,
              evaluationId,
              criterionId: critere.id,
              ratingHalfPoints: notesRetenues[i]!,
            })),
          });
        }
        if (statut !== 'SUBMITTED' && statut !== 'FINALIZED') continue;

        // Le score se fige à la soumission, par le moteur de `HRP-083`.
        const criteres: CritereNote[] = modele.criteria.map((critere, i) => ({
          critereId: critere.id,
          libelle: critere.label,
          ponderationCentiemes: critere.weight,
          obligatoire: critere.required,
          nonApplicable: false,
          noteCentiemes: noteCentiemesDepuisDemiPoints(notesRetenues[i]!),
        }));
        const score = calculerScore({ maximum: modele.scaleMax }, criteres);
        const soumission =
          c.status === 'CLOSED' ? instant('2026-02-10T10:00:00Z') : instant('2026-12-03T10:00:00Z');
        await prisma.evaluation.update({
          where: { id: evaluationId },
          data: {
            status: 'SUBMITTED',
            submittedAt: soumission,
            scoreHundredths: score.scoreCentiemes,
            scoreDetail: {
              ...score,
              evaluationId,
              modele: { id: modele.id, nom: modele.name, version: modele.version },
              calculeLe: null,
            } as object,
            scoreComputedAt: soumission,
          },
        });
        if (statut === 'FINALIZED') {
          await prisma.evaluation.update({
            where: { id: evaluationId },
            data: { status: 'FINALIZED', finalizedAt: instant(c.closedAt!) },
          });
        }
      }
    }

    // --- Objectifs ---------------------------------------------------------
    for (const o of data.objectifs) {
      const objectifId = idDemo(`objectif:${o.cle}`);
      if (await prisma.objective.findUnique({ where: { id: objectifId }, select: { id: true } }))
        continue;
      await prisma.objective.create({
        data: {
          id: objectifId,
          tenantId: T,
          employeeId: dossier.get(o.dossier)!,
          title: o.title,
          description: o.description,
          successCriterion: o.successCriterion,
          dueOn: jour(o.dueOn),
          weightHundredths: o.weight ?? null,
          createdByUserId: compte(o.auteur),
          createdAt: instant('2026-09-15T09:00:00Z'),
        },
      });
      await prisma.objectiveMilestone.createMany({
        data: o.jalons.map((j) => ({
          tenantId: T,
          objectiveId: objectifId,
          label: j.label,
          dueOn: jour(j.dueOn),
          status: j.atteintLe ? ('ATTEINT' as const) : ('A_FAIRE' as const),
          achievedOn: j.atteintLe ? jour(j.atteintLe) : null,
        })),
      });
      if (o.suivis.length > 0) {
        await prisma.objectiveUpdate.createMany({
          data: o.suivis.map((s) => ({
            tenantId: T,
            objectiveId: objectifId,
            authorUserId: compte(s.auteur),
            progressPercent: s.progression,
            comment: s.commentaire ?? null,
            createdAt: instant(s.le),
          })),
        });
      }
      // Clore en dernier : un objectif clos refuse jalons et suivis (`CA-8`).
      if (o.issue) {
        await prisma.objective.update({
          where: { id: objectifId },
          data: { status: o.issue.status, closedAt: instant(o.issue.le) },
        });
      }
    }

    // --- Délégation --------------------------------------------------------
    const delegationId = idDemo('delegation:manager-rh:2026-12');
    if (
      !(await prisma.delegation.findUnique({ where: { id: delegationId }, select: { id: true } }))
    ) {
      await prisma.delegation.create({
        data: {
          id: delegationId,
          tenantId: T,
          domain: 'CONGES',
          delegatorUserId: compte(data.delegation.delegant),
          delegateUserId: compte(data.delegation.delegataire),
          startsOn: jour(data.delegation.du),
          endsOn: jour(data.delegation.au),
          createdByUserId: compte(data.delegation.delegant),
        },
      });
    }

    // --- Budgets de primes -------------------------------------------------
    for (const b of data.budgets) {
      const departmentId = dept.get(b.dept)!;
      await prisma.bonusBudget.upsert({
        where: {
          tenantId_departmentId_fiscalYear: { tenantId: T, departmentId, fiscalYear: 2026 },
        },
        update: {},
        create: {
          tenantId: T,
          departmentId,
          fiscalYear: 2026,
          allocatedCents: b.montant,
          consolidation: b.consolidation,
          createdByUserId: compte(ADMIN),
        },
      });
    }
  },
});
