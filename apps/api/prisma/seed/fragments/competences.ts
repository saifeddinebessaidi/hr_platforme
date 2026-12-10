import { defineFragment } from '../runner';
import { TENANT_PRINCIPAL } from './tenants';

/**
 * Référentiel de compétences de départ (`HRP-105`, `EXI-POS-03`).
 *
 * **Partir d'une page vide est le meilleur moyen de ne jamais commencer**
 * (`HRP-077`, même argument) — et ici l'enjeu est plus grand qu'un confort de
 * saisie : un référentiel qu'on remplit au fil de l'eau se remplit de
 * doublons, et un doublon n'abîme pas le rangement, il casse la
 * correspondance interne de `HRP-110`. Vingt compétences nommées d'avance,
 * c'est vingt libellés que personne n'improvise.
 *
 * Elles sont **indicatives, pas prescriptives** : l'entreprise renomme,
 * archive et fusionne. C'est pourquoi le fragment n'`upsert` que la création
 * et ne réécrit jamais une ligne existante — un seed rejoué ne doit pas
 * défaire le ménage que quelqu'un a fait.
 */

interface CompetenceDemo {
  id: string;
  libelle: string;
  categorie: 'TECHNIQUE' | 'METIER' | 'TRANSVERSE' | 'LANGUE';
}

/**
 * Identifiants stables : le fragment est rejouable, donc il `upsert`.
 *
 * `label_normalized` est laissé vide à la création — le déclencheur
 * `skill_normalize` le remplit, et c'est lui l'auteur unique (`HRP-105`).
 */
const COMPETENCES: readonly CompetenceDemo[] = [
  { id: '01930000-0000-7000-8000-0000000c0001', libelle: 'JavaScript', categorie: 'TECHNIQUE' },
  { id: '01930000-0000-7000-8000-0000000c0002', libelle: 'TypeScript', categorie: 'TECHNIQUE' },
  { id: '01930000-0000-7000-8000-0000000c0003', libelle: 'SQL', categorie: 'TECHNIQUE' },
  { id: '01930000-0000-7000-8000-0000000c0004', libelle: 'Python', categorie: 'TECHNIQUE' },
  {
    id: '01930000-0000-7000-8000-0000000c0005',
    libelle: 'Administration système',
    categorie: 'TECHNIQUE',
  },
  {
    id: '01930000-0000-7000-8000-0000000c0006',
    libelle: 'Sécurité des systèmes',
    categorie: 'TECHNIQUE',
  },
  { id: '01930000-0000-7000-8000-0000000c0007', libelle: 'Gestion de projet', categorie: 'METIER' },
  {
    id: '01930000-0000-7000-8000-0000000c0008',
    libelle: 'Comptabilité générale',
    categorie: 'METIER',
  },
  {
    id: '01930000-0000-7000-8000-0000000c0009',
    libelle: 'Paie et déclarations sociales',
    categorie: 'METIER',
  },
  { id: '01930000-0000-7000-8000-0000000c000a', libelle: 'Recrutement', categorie: 'METIER' },
  { id: '01930000-0000-7000-8000-0000000c000b', libelle: 'Relation client', categorie: 'METIER' },
  {
    id: '01930000-0000-7000-8000-0000000c000c',
    libelle: 'Négociation commerciale',
    categorie: 'METIER',
  },
  {
    id: '01930000-0000-7000-8000-0000000c000d',
    libelle: 'Achats et approvisionnement',
    categorie: 'METIER',
  },
  {
    id: '01930000-0000-7000-8000-0000000c000e',
    libelle: 'Communication écrite',
    categorie: 'TRANSVERSE',
  },
  {
    id: '01930000-0000-7000-8000-0000000c000f',
    libelle: 'Animation de réunion',
    categorie: 'TRANSVERSE',
  },
  {
    id: '01930000-0000-7000-8000-0000000c0010',
    libelle: 'Encadrement d’équipe',
    categorie: 'TRANSVERSE',
  },
  {
    id: '01930000-0000-7000-8000-0000000c0011',
    libelle: 'Résolution de problèmes',
    categorie: 'TRANSVERSE',
  },
  { id: '01930000-0000-7000-8000-0000000c0012', libelle: 'Français', categorie: 'LANGUE' },
  { id: '01930000-0000-7000-8000-0000000c0013', libelle: 'Anglais', categorie: 'LANGUE' },
  { id: '01930000-0000-7000-8000-0000000c0014', libelle: 'Arabe', categorie: 'LANGUE' },
];

export const competencesFragment = defineFragment({
  key: 'competences',
  label: 'Référentiel de compétences de départ',
  data: { competences: COMPETENCES },
  apply: async (prisma, data) => {
    for (const competence of data.competences) {
      await prisma.skill.upsert({
        where: { id: competence.id },
        // `update: {}` — un seed rejoué ne défait pas le ménage de
        // l'entreprise : renommée, archivée ou fusionnée, la ligne reste
        // telle qu'elle est.
        update: {},
        create: {
          id: competence.id,
          tenantId: TENANT_PRINCIPAL,
          label: competence.libelle,
          labelNormalized: '',
          category: competence.categorie,
        },
      });
    }
  },
});
