import { defineFragment } from '../runner';
import { TENANT_PRINCIPAL } from './tenants';

/**
 * Catalogue de fiches de poste de départ (`HRP-109`, `EXI-POS-02`).
 *
 * **Partir d'une page vide est le meilleur moyen de ne jamais commencer**
 * (`HRP-077`, `HRP-105`, même argument). Trois fiches **publiées**, donc
 * immédiatement choisissables par une demande (`CA-4`) : une fiche livrée en
 * brouillon n'aurait servi à personne tant que quelqu'un n'aurait pas pensé à
 * la publier, ce qui est exactement le pas qu'un seed existe pour éviter.
 *
 * Elles citent le **référentiel** de `HRP-105` (`CA-6`) et jamais du texte
 * libre : c'est la démonstration même de ce que le ticket défend — sans
 * vocabulaire commun, « JS » et « JavaScript » sont deux compétences et la
 * correspondance de `HRP-110` ne trouve personne.
 *
 * **La fiche naît en brouillon puis se publie**, en deux écritures et non en
 * une : le déclencheur `hrp_competence_modele_poste_figee` refuse d'insérer
 * une exigence sous un modèle déjà publié, et il a raison — les exigences
 * d'une fiche en service ne bougent plus (`CA-2`). Le seed emprunte donc le
 * chemin que l'écran emprunte, plutôt qu'une porte dérobée ; s'il avait fallu
 * en ouvrir une, c'est le ticket qui aurait été à revoir.
 *
 * **Rien n'est touché si la ligne existe** (`HRP-105`, même règle) : un seed
 * rejoué ne défait pas le ménage de l'entreprise, et il ne **republie pas**
 * une fiche que quelqu'un vient d'archiver.
 */

interface ExigenceDemo {
  competenceId: string;
  exigence: 'REQUISE' | 'SOUHAITEE';
  niveauMin: number;
}

interface FicheDemo {
  id: string;
  intitule: string;
  missions: string;
  experienceMinAnnees: number;
  competences: readonly ExigenceDemo[];
}

/** Les identifiants du référentiel de `HRP-105`, cités et non recopiés. */
const C = {
  JAVASCRIPT: '01930000-0000-7000-8000-0000000c0001',
  TYPESCRIPT: '01930000-0000-7000-8000-0000000c0002',
  SQL: '01930000-0000-7000-8000-0000000c0003',
  GESTION_PROJET: '01930000-0000-7000-8000-0000000c0007',
  RECRUTEMENT: '01930000-0000-7000-8000-0000000c000a',
  RELATION_CLIENT: '01930000-0000-7000-8000-0000000c000b',
} as const;

const FICHES: readonly FicheDemo[] = [
  {
    id: '01930000-0000-7000-8000-0000000f0001',
    intitule: 'Développeur back-end',
    missions:
      'Concevoir et maintenir les services applicatifs de la plateforme. ' +
      'Rédiger les tests qui accompagnent chaque évolution. ' +
      "Participer aux revues de code de l'équipe.",
    experienceMinAnnees: 3,
    competences: [
      { competenceId: C.TYPESCRIPT, exigence: 'REQUISE', niveauMin: 3 },
      { competenceId: C.SQL, exigence: 'REQUISE', niveauMin: 2 },
      { competenceId: C.JAVASCRIPT, exigence: 'SOUHAITEE', niveauMin: 2 },
    ],
  },
  {
    id: '01930000-0000-7000-8000-0000000f0002',
    intitule: 'Chef de projet',
    missions:
      'Piloter un portefeuille de projets : périmètre, délais, budget. ' +
      'Animer les comités de suivi et rendre compte aux directions concernées. ' +
      'Identifier les risques et proposer les arbitrages.',
    experienceMinAnnees: 5,
    competences: [
      { competenceId: C.GESTION_PROJET, exigence: 'REQUISE', niveauMin: 3 },
      { competenceId: C.RELATION_CLIENT, exigence: 'SOUHAITEE', niveauMin: 2 },
    ],
  },
  {
    id: '01930000-0000-7000-8000-0000000f0003',
    intitule: 'Chargé de recrutement',
    missions:
      'Recueillir le besoin auprès des managers et rédiger les annonces. ' +
      'Conduire les entretiens de pré-qualification. ' +
      "Suivre les candidatures jusqu'à la décision et préparer l'intégration.",
    experienceMinAnnees: 2,
    competences: [
      { competenceId: C.RECRUTEMENT, exigence: 'REQUISE', niveauMin: 3 },
      { competenceId: C.RELATION_CLIENT, exigence: 'SOUHAITEE', niveauMin: 2 },
    ],
  },
];

export const fichesPosteFragment = defineFragment({
  key: 'fiches-poste',
  label: 'Catalogue de fiches de poste de départ',
  data: { fiches: FICHES },
  apply: async (prisma, data) => {
    for (const fiche of data.fiches) {
      const existe = await prisma.jobTemplate.findUnique({
        where: { id: fiche.id },
        select: { id: true },
      });
      if (existe) continue;

      await prisma.jobTemplate.create({
        data: {
          id: fiche.id,
          tenantId: TENANT_PRINCIPAL,
          title: fiche.intitule,
          missions: fiche.missions,
          minExperienceYears: fiche.experienceMinAnnees,
          version: 1,
          parentId: null,
          skills: {
            create: fiche.competences.map((exigence) => ({
              tenantId: TENANT_PRINCIPAL,
              skillId: exigence.competenceId,
              requirement: exigence.exigence,
              minLevel: exigence.niveauMin,
            })),
          },
        },
      });

      // Publiée ensuite : une fiche en brouillon ne se propose pas à une
      // demande (`CA-4`), et le seed n'aurait alors rien débloqué.
      await prisma.jobTemplate.update({ where: { id: fiche.id }, data: { status: 'PUBLIE' } });
    }
  },
});
