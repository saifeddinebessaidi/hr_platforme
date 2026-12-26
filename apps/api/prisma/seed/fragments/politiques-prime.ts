import { defineFragment } from '../runner';
import { TENANT_PRINCIPAL } from './tenants';

/**
 * Politique de primes de départ (`HRP-117`, `EXI-PRI-01`, `RG-PRI-01`).
 *
 * **C'est l'exemple de la documentation, transposé** : « 4,5 et plus → 1,3 ;
 * de 3,5 à 4,5 → 1,2 ; de 2,5 à 3,5 → 1,0 ; en dessous → 0 ». Il est écrit
 * ici en **pourcentage de score** et non en points, parce que deux grilles
 * d'évaluation n'ont pas la même échelle (`HRP-075`, `HRP-094`, `HRP-113`) —
 * sur cinq, 4,5 valent 90 %, 3,5 valent 70 % et 2,5 valent 50 %.
 *
 * Le barème **couvre `[0, 100 %]` sans trou ni recouvrement** : c'est la
 * démonstration de `CA-2` et `CA-3` autant qu'un point de départ. Partir
 * d'une page vide est le meilleur moyen de ne jamais commencer (`HRP-077`,
 * `HRP-105`, `HRP-109`, même argument).
 *
 * Elle est livrée **active**, donc utilisable sans qu'on pense à la mettre
 * en service — et `CA-7` se lit dans le nom : « Prime annuelle de
 * performance », une **recommandation**, jamais un versement.
 *
 * **Rien n'est touché si la ligne existe** : un seed rejoué ne défait pas le
 * ménage de l'entreprise, et il ne réactive pas une politique que quelqu'un
 * vient d'archiver.
 */

const POLITIQUE_ID = '01930000-0000-7000-8000-00000000b001';

/** Pourcentages en centièmes de pour cent, multiplicateurs en millièmes. */
const TRANCHES = [
  { scoreMin: 0, scoreMax: 5_000, multiplicateur: 0 },
  { scoreMin: 5_000, scoreMax: 7_000, multiplicateur: 1_000 },
  { scoreMin: 7_000, scoreMax: 9_000, multiplicateur: 1_200 },
  { scoreMin: 9_000, scoreMax: 10_000, multiplicateur: 1_300 },
] as const;

export const politiquesPrimeFragment = defineFragment({
  key: 'politiques-prime',
  label: 'Politique de primes de départ',
  data: { politiqueId: POLITIQUE_ID, tranches: TRANCHES },
  apply: async (prisma, data) => {
    const existe = await prisma.bonusPolicy.findUnique({
      where: { id: data.politiqueId },
      select: { id: true },
    });
    if (existe) return;

    await prisma.bonusPolicy.create({
      data: {
        id: data.politiqueId,
        tenantId: TENANT_PRINCIPAL,
        // La première version d'une lignée porte son propre identifiant.
        lineageId: data.politiqueId,
        version: 1,
        name: 'Prime annuelle de performance',
        status: 'ACTIVE',
        // Population vide : tout le monde. Une entreprise qui n'a pas encore
        // décidé de découpage n'a rien à remplir (`HRP-099`). Écrite en toutes
        // lettres : ces colonnes sont `NOT NULL` sans défaut en base, et les
        // omettre faisait échouer le seed sur une base vierge.
        eligibleDepartmentIds: [],
        eligibleGradeIds: [],
        eligibleSiteIds: [],
        minTenureMonths: 6,
        eligibleStatuses: ['ACTIVE'],
        base: 'SALAIRE_ELIGIBLE',
        // Taux cible de 10 %, plafond à 20 % de la base : le plafond mord
        // sur le multiplicateur le plus haut, ce qui rend la notion
        // lisible dès la première lecture plutôt que théorique.
        targetRateHundredths: 1_000,
        capKind: 'POURCENTAGE_BASE',
        capValue: 2_000,
        tiers: {
          create: data.tranches.map((tranche) => ({
            tenantId: TENANT_PRINCIPAL,
            scoreMinHundredths: tranche.scoreMin,
            scoreMaxHundredths: tranche.scoreMax,
            multiplierThousandths: tranche.multiplicateur,
          })),
        },
      },
    });
  },
});
