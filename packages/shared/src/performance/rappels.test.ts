import { describe, expect, it } from 'vitest';
import {
  CADENCE_RELANCE_JOURS,
  NATURES_AUTOMATIQUES,
  NATURES_RAPPEL,
  RAPPEL_VERS_RH,
  SEUILS_RAPPEL_DEFAUT,
  rappelDu,
  seuilsNormalises,
  type CampagneARappeler,
  type ChargeEvaluateur,
} from './rappels';

const CAMPAGNE: CampagneARappeler = {
  ouvertureLe: '2028-01-05',
  clotureLe: '2028-01-31',
  seuils: SEUILS_RAPPEL_DEFAUT,
};

function charge(partiel: Partial<ChargeEvaluateur> = {}): ChargeEvaluateur {
  return {
    evaluateurId: 'mgr-1',
    aRendre: 3,
    dejaEnvoyees: [],
    seuilsCouverts: [],
    dernierRappelLe: null,
    derniereRelanceLe: null,
    ...partiel,
  };
}

describe('HRP-093 — les natures de rappel', () => {
  it('déclarent celles que la tâche produit, sans négation', () => {
    // « Tout sauf manuelle » aurait produit d'office toute nature ajoutée
    // demain (`HRP-080`, même règle).
    expect([...NATURES_AUTOMATIQUES]).toEqual([
      'ECHEANCE_DEPASSEE',
      'ECHEANCE_PROCHE',
      'OUVERTURE',
    ]);
    expect(NATURES_AUTOMATIQUES.every((nature) => NATURES_RAPPEL.includes(nature))).toBe(true);
  });

  it('disent elles-mêmes si les RH sont en copie', () => {
    expect(Object.keys(RAPPEL_VERS_RH).sort()).toEqual([...NATURES_RAPPEL].sort());
    expect(NATURES_RAPPEL.filter((nature) => RAPPEL_VERS_RH[nature])).toEqual([
      'ECHEANCE_DEPASSEE',
    ]);
  });
});

describe('HRP-093 — CA-1, l’ouverture', () => {
  it('ne part pas avant que la saisie soit ouverte', () => {
    expect(rappelDu(CAMPAGNE, charge(), '2028-01-04')).toBeNull();
  });

  it('part le jour de l’ouverture, une seule fois', () => {
    expect(rappelDu(CAMPAGNE, charge(), '2028-01-05')).toEqual({
      nature: 'OUVERTURE',
      seuil: null,
    });
    expect(rappelDu(CAMPAGNE, charge({ dejaEnvoyees: ['OUVERTURE'] }), '2028-01-06')).toBeNull();
  });

  it('se rattrape après un arrêt, tant qu’aucun seuil n’est franchi', () => {
    // Sélection « échue et pas encore envoyée », jamais « le jour même »
    // (`HRP-038`, `HRP-046`).
    expect(rappelDu(CAMPAGNE, charge(), '2028-01-10')).toMatchObject({ nature: 'OUVERTURE' });
  });
});

describe('HRP-093 — CA-2, CA-6 : les seuils', () => {
  it('partent au premier seuil franchi', () => {
    // Clôture le 31, seuil 7 : franchi à partir du 24, pas avant — et
    // l'ouverture étant déjà partie, la veille n'appelle rien.
    expect(rappelDu(CAMPAGNE, charge({ dejaEnvoyees: ['OUVERTURE'] }), '2028-01-23')).toBeNull();
    expect(rappelDu(CAMPAGNE, charge({ dejaEnvoyees: ['OUVERTURE'] }), '2028-01-24')).toEqual({
      nature: 'ECHEANCE_PROCHE',
      seuil: 7,
    });
  });

  it('ne repartent pas sur un seuil déjà couvert', () => {
    expect(
      rappelDu(
        CAMPAGNE,
        charge({ dejaEnvoyees: ['OUVERTURE', 'ECHEANCE_PROCHE'], seuilsCouverts: [7] }),
        '2028-01-25',
      ),
    ).toBeNull();
  });

  it('prend le seuil le plus urgent quand deux ont été franchis', () => {
    // Serveur arrêté du 24 au 31 : relancer à J-7 le jour de l'échéance
    // décrirait une urgence passée.
    expect(rappelDu(CAMPAGNE, charge({ dejaEnvoyees: ['OUVERTURE'] }), '2028-01-31')).toEqual({
      nature: 'ECHEANCE_PROCHE',
      seuil: 0,
    });
  });

  it('respecte des seuils configurés à la place des défauts — CA-6', () => {
    const configuree = { ...CAMPAGNE, seuils: [14, 3] };
    // J-14 : le 17. Les défauts n'auraient encore rien envoyé.
    expect(rappelDu(configuree, charge({ dejaEnvoyees: ['OUVERTURE'] }), '2028-01-17')).toEqual({
      nature: 'ECHEANCE_PROCHE',
      seuil: 14,
    });
    expect(rappelDu(CAMPAGNE, charge({ dejaEnvoyees: ['OUVERTURE'] }), '2028-01-17')).toBeNull();
  });

  it('normalise les seuils en ordre d’urgence croissante, sans doublon', () => {
    expect(seuilsNormalises([3, 14, 3])).toEqual([14, 3]);
  });
});

describe('HRP-093 — CA-3, l’échéance dépassée', () => {
  it('relance dès le lendemain de l’échéance', () => {
    expect(
      rappelDu(CAMPAGNE, charge({ dejaEnvoyees: ['OUVERTURE', 'ECHEANCE_PROCHE'] }), '2028-02-01'),
    ).toEqual({ nature: 'ECHEANCE_DEPASSEE', seuil: null });
  });

  it('reprend tous les trois jours, en comptant depuis le dernier envoi', () => {
    const apres = charge({ derniereRelanceLe: '2028-02-01' });
    expect(rappelDu(CAMPAGNE, apres, '2028-02-03')).toBeNull();
    expect(rappelDu(CAMPAGNE, apres, '2028-02-04')).toMatchObject({
      nature: 'ECHEANCE_DEPASSEE',
    });
    expect(CADENCE_RELANCE_JOURS).toBe(3);
  });

  it('ne rattrape pas trois relances d’un coup après une semaine d’arrêt', () => {
    // Le compte part du **dernier envoi**, jamais d'un calendrier : un seul
    // message part, et le suivant trois jours plus tard.
    const apres = charge({ derniereRelanceLe: '2028-02-01' });
    expect(rappelDu(CAMPAGNE, apres, '2028-02-10')).toMatchObject({
      nature: 'ECHEANCE_DEPASSEE',
    });
  });

  it('ne rattrape plus un seuil antérieur une fois l’échéance passée', () => {
    expect(
      rappelDu(
        CAMPAGNE,
        charge({ dernierRappelLe: '2028-02-01', derniereRelanceLe: '2028-02-01' }),
        '2028-02-02',
      ),
    ).toBeNull();
  });
});

describe('HRP-093 — CA-4, CA-5 : ce qui ne part pas', () => {
  it('ne rappelle rien à un manager qui a tout rendu — CA-5', () => {
    expect(rappelDu(CAMPAGNE, charge({ aRendre: 0 }), '2028-02-01')).toBeNull();
  });

  it('n’envoie rien deux fois le même jour, quelle qu’en soit la nature — CA-4', () => {
    // La clé est `(entreprise, campagne, évaluateur, jour)` : une relance
    // manuelle du matin (`HRP-092`) ferme la journée pour la tâche aussi.
    expect(rappelDu(CAMPAGNE, charge({ dernierRappelLe: '2028-02-01' }), '2028-02-01')).toBeNull();
  });
});
