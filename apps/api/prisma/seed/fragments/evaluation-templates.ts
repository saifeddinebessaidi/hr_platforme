import { defineFragment } from '../runner';
import { TENANT_PRINCIPAL } from './tenants';

/**
 * Grille d'évaluation de référence (HRP-077, `CA-7`).
 *
 * **Partir d'une page vide est le meilleur moyen de ne jamais commencer.** Le
 * critère d'acceptation demande qu'une grille de référence existe au seed,
 * pour qu'une entreprise la duplique et l'adapte plutôt que d'inventer ses
 * quatre critères un lundi matin.
 *
 * Les pondérations sont celles de la documentation produit — 40/25/20/15
 * (`CA-EVA-02`) —, en centièmes de pour cent. L'échelle est de 1 à 5, pas
 * entier, avec **ses cinq paliers nommés** : c'est ce qui réduit l'écart
 * d'interprétation entre managers, et une échelle muette aurait montré
 * l'écran sans montrer ce qui fait la grille.
 *
 * Elle est livrée **publiée** : une grille de référence en brouillon
 * donnerait l'impression d'un travail inachevé, et l'entreprise qui la
 * duplique obtient de toute façon un brouillon (`HRP-075`).
 */

/** Identifiant stable : le fragment est rejouable, donc il `upsert`. */
const MODELE_REFERENCE = '01930000-0000-7000-8000-0000000e0001';

interface CritereDemo {
  id: string;
  libelle: string;
  consigne: string;
  ponderation: number;
  ordre: number;
}

const CRITERES: readonly CritereDemo[] = [
  {
    id: '01930000-0000-7000-8000-0000000e1001',
    libelle: 'Qualité du travail',
    consigne:
      'Fiabilité et finition de ce qui est produit. 3 : le travail est conforme à ce qui était attendu. 5 : il dépasse l’attendu et sert de référence aux autres.',
    ponderation: 4000,
    ordre: 0,
  },
  {
    id: '01930000-0000-7000-8000-0000000e1002',
    libelle: 'Autonomie',
    consigne:
      'Capacité à décider seul dans son périmètre. 3 : avance sans supervision sur les sujets connus. 5 : tranche sur des sujets nouveaux et rend compte de ses arbitrages.',
    ponderation: 2500,
    ordre: 1,
  },
  {
    id: '01930000-0000-7000-8000-0000000e1003',
    libelle: 'Collaboration',
    consigne:
      'Contribution au travail des autres. 3 : répond aux sollicitations et partage ce qu’il sait. 5 : fait monter son équipe, y compris hors de son périmètre.',
    ponderation: 2000,
    ordre: 2,
  },
  {
    id: '01930000-0000-7000-8000-0000000e1004',
    libelle: 'Respect des délais',
    consigne:
      'Tenue des engagements pris. 3 : les échéances sont tenues, les retards annoncés à l’avance. 5 : les risques de retard sont signalés avant qu’ils ne se matérialisent.',
    ponderation: 1500,
    ordre: 3,
  },
];

/** Les cinq paliers, indexés par la valeur en demi-points (`HRP-075`). */
const PALIERS = {
  '2': 'Insuffisant',
  '4': 'Partiellement atteint',
  '6': 'Conforme aux attentes',
  '8': 'Dépasse les attentes',
  '10': 'Exceptionnel',
};

export const evaluationTemplatesFragment = defineFragment({
  key: 'evaluation-templates',
  label: 'Grille d’évaluation de référence',
  data: { modele: MODELE_REFERENCE, criteres: CRITERES, paliers: PALIERS },
  apply: async (prisma, data) => {
    await prisma.evaluationTemplate.upsert({
      where: { id: data.modele },
      update: {},
      create: {
        id: data.modele,
        tenantId: TENANT_PRINCIPAL,
        name: 'Entretien annuel — grille de référence',
        description:
          'Grille fournie avec la plateforme. Dupliquez-la pour l’adapter à votre entreprise plutôt que de partir d’une page vide.',
        status: 'PUBLISHED',
        version: 1,
        scaleMin: 1,
        scaleMax: 5,
        scaleStep: 'UNIT',
        scaleLabels: data.paliers,
      },
    });

    for (const critere of data.criteres) {
      await prisma.evaluationCriterion.upsert({
        where: { id: critere.id },
        update: {},
        create: {
          id: critere.id,
          tenantId: TENANT_PRINCIPAL,
          templateId: data.modele,
          label: critere.libelle,
          guidance: critere.consigne,
          weight: critere.ponderation,
          position: critere.ordre,
          required: true,
        },
      });
    }
  },
});
