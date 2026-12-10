import { describe, expect, it } from 'vitest';
import {
  agregerLesMouvements,
  ajustementSoldeSchema,
  dateDArret,
  moisCouverts,
  periodeAnnuelle,
  periodeMensuelle,
  proratiser,
  signeAttendu,
  type MouvementAgregeable,
} from './solde.schema';

/**
 * Agrégation d'un solde, proratisation, période (HRP-058).
 *
 * Éprouvées **sans base** : ce sont des sommes et des comparaisons de dates.
 * `RG-CON-02` se vérifie ici une fois pour toutes, et l'intégration n'a plus
 * qu'à montrer que les mouvements écrits sont les bons.
 *
 * Jeu de cas limites (`HRP-100`, `CA-5`) :
 *
 * | Nature       | Cas éprouvé                                               |
 * | ------------ | --------------------------------------------------------- |
 * | Valeur nulle | aucun mouvement → zéro partout ; présence nulle → zéro     |
 * | Borne        | mois d'arrivée compté entier, mois de départ, hors année   |
 * | Borne        | solde d'un parti figé à sa date de départ (`CA-8`)         |
 * | Arrondi      | proratisation au plus proche, jamais vers le bas           |
 * | Signe        | le signe imposé par la nature du mouvement                  |
 * | Concurrence  | **pas ici** — voir plus bas                                 |
 *
 * La **concurrence ne s'éprouve pas dans ce fichier et ne le peut pas** : le
 * contrôle de solde de `CA-3` est un `pg_advisory_xact_lock` pris avant la
 * lecture du disponible, c'est-à-dire une propriété de la transaction et non
 * de la somme. Elle vit dans `apps/api/src/conges/solde.int.spec.ts`, sur deux
 * demandes réellement simultanées. L'écrire ici aurait produit un test qui
 * passe sans rien garantir.
 */

const mouvement = (
  nature: MouvementAgregeable['nature'],
  quantite: number,
): MouvementAgregeable => ({ nature, quantiteDemiJournees: quantite });

describe('agregerLesMouvements', () => {
  it('applique la formule de RG-CON-02 — CA-1', () => {
    // 22 jours acquis, 5 pris, 3 en attente → 14 disponibles.
    const totaux = agregerLesMouvements([
      mouvement('ACQUISITION', 44),
      mouvement('PRISE', -10),
      mouvement('RESERVATION', -6),
    ]);

    expect(totaux.acquisDemiJournees).toBe(44);
    expect(totaux.prisDemiJournees).toBe(10);
    expect(totaux.enAttenteDemiJournees).toBe(6);
    expect(totaux.disponibleDemiJournees).toBe(28);
  });

  it('restitue les jours d’une réservation libérée — CA-2', () => {
    const totaux = agregerLesMouvements([
      mouvement('ACQUISITION', 44),
      mouvement('RESERVATION', -4),
      mouvement('LIBERATION', 4),
    ]);

    expect(totaux.enAttenteDemiJournees).toBe(0);
    expect(totaux.disponibleDemiJournees).toBe(44);
  });

  it('compte la perte et l’ajustement dans l’acquis', () => {
    const totaux = agregerLesMouvements([
      mouvement('REPORT', 20),
      mouvement('PERTE', -8),
      mouvement('AJUSTEMENT', 2),
    ]);

    expect(totaux.acquisDemiJournees).toBe(14);
    expect(totaux.disponibleDemiJournees).toBe(14);
  });

  it('garde l’égalité disponible = acquis − pris − en attente', () => {
    const totaux = agregerLesMouvements([
      mouvement('ACQUISITION', 44),
      mouvement('PRISE', -7),
      mouvement('RESERVATION', -5),
      mouvement('LIBERATION', 2),
      mouvement('AJUSTEMENT', -3),
    ]);

    expect(totaux.disponibleDemiJournees).toBe(
      totaux.acquisDemiJournees - totaux.prisDemiJournees - totaux.enAttenteDemiJournees,
    );
  });

  it('rend zéro partout sans mouvement', () => {
    expect(agregerLesMouvements([])).toEqual({
      acquisDemiJournees: 0,
      prisDemiJournees: 0,
      enAttenteDemiJournees: 0,
      disponibleDemiJournees: 0,
    });
  });
});

describe('signeAttendu', () => {
  it('impose le signe des natures qui en ont un', () => {
    expect(signeAttendu('ACQUISITION')).toBe(1);
    expect(signeAttendu('PRISE')).toBe(-1);
    expect(signeAttendu('PERTE')).toBe(-1);
    expect(signeAttendu('AJUSTEMENT')).toBeNull();
  });
});

describe('moisCouverts', () => {
  it('compte douze mois pour une année pleine', () => {
    expect(moisCouverts(2026, '2020-01-01', null)).toBe(12);
  });

  it('part du mois d’arrivée, celui-ci compté en entier — CA-7', () => {
    expect(moisCouverts(2026, '2026-04-20', null)).toBe(9);
    expect(moisCouverts(2026, '2026-01-31', null)).toBe(12);
  });

  it('s’arrête au mois de départ', () => {
    expect(moisCouverts(2026, '2020-01-01', '2026-03-15')).toBe(3);
    expect(moisCouverts(2026, '2026-04-01', '2026-06-30')).toBe(3);
  });

  it('rend zéro hors de l’année', () => {
    expect(moisCouverts(2026, '2027-01-01', null)).toBe(0);
    expect(moisCouverts(2026, '2020-01-01', '2025-12-31')).toBe(0);
  });
});

describe('proratiser', () => {
  it('rend le droit entier sur une année pleine', () => {
    expect(proratiser(44, 12)).toBe(44);
  });

  it('arrondit au plus proche, jamais systématiquement vers le bas', () => {
    // 44 × 9/12 = 33 pile ; 44 × 7/12 = 25,66… → 26.
    expect(proratiser(44, 9)).toBe(33);
    expect(proratiser(44, 7)).toBe(26);
  });

  it('rend zéro pour une présence nulle', () => {
    expect(proratiser(44, 0)).toBe(0);
  });
});

describe('dateDArret', () => {
  it('fige le solde d’un dossier parti à sa date de départ — CA-8', () => {
    expect(dateDArret('LEFT', '2026-03-31', '2026-06-01')).toEqual({
      arreteAu: '2026-03-31',
      fige: true,
    });
  });

  it('ne fige rien pour un dossier en poste', () => {
    expect(dateDArret('ACTIVE', null, '2026-06-01')).toEqual({
      arreteAu: '2026-06-01',
      fige: false,
    });
    // En préavis, le solde court encore : le départ n'a pas eu lieu.
    expect(dateDArret('NOTICE', '2026-12-31', '2026-06-01').fige).toBe(false);
  });
});

describe('périodes', () => {
  it('nomme la période d’idempotence', () => {
    expect(periodeMensuelle('2026-03-01')).toBe('2026-03');
    expect(periodeAnnuelle('2026-03-01')).toBe('2026');
  });
});

describe('ajustementSoldeSchema', () => {
  const base = {
    typeCongeId: '01940000-0000-7000-8000-000000000001',
    quantiteDemiJournees: 4,
    motif: 'Reprise du reliquat 2025',
  };

  it('exige un motif d’au moins dix caractères — CA-4', () => {
    expect(ajustementSoldeSchema.safeParse(base).success).toBe(true);
    expect(ajustementSoldeSchema.safeParse({ ...base, motif: 'erreur' }).success).toBe(false);
  });

  it('refuse un ajustement nul', () => {
    expect(ajustementSoldeSchema.safeParse({ ...base, quantiteDemiJournees: 0 }).success).toBe(
      false,
    );
  });

  it('accepte un ajustement négatif', () => {
    expect(ajustementSoldeSchema.safeParse({ ...base, quantiteDemiJournees: -4 }).success).toBe(
      true,
    );
  });
});
