import { describe, expect, it } from 'vitest';
import {
  DUREE_DELEGATION_MAX_JOURS,
  REFUS_DELEGATION,
  creerDelegationPourAutruiSchema,
  creerDelegationSchema,
  delegationActive,
  dureeEnJours,
  etatDelegation,
  periodesSeRecouvrent,
  refusDeDelegation,
  type DelegationProjetee,
} from './delegation';

/**
 * Délégation de la validation des congés — fonctions pures (HRP-127,
 * `EXI-CON-06`, `RG-CON-04`) : l'état dérivé des dates (`CA-2`, `CA-6`) et
 * le refus d'une délégation nouvelle (`CA-7`).
 */

const AUJOURDHUI = '2027-03-10';
const A = 'u-a';
const B = 'u-b';
const C = 'u-c';

function existante(partiel: Partial<DelegationProjetee> = {}): DelegationProjetee {
  return {
    delegantUserId: A,
    delegataireUserId: B,
    debut: '2027-03-10',
    fin: '2027-03-20',
    revoqueeLe: null,
    ...partiel,
  };
}

describe('etatDelegation — l’expiration est une date, jamais une tâche', () => {
  const periode = { debut: '2027-03-10', fin: '2027-03-20', revoqueeLe: null };

  it('est à venir avant son début', () => {
    expect(etatDelegation(periode, '2027-03-09')).toBe('A_VENIR');
  });

  it('est active sur ses deux bornes, incluses — CA-1', () => {
    expect(etatDelegation(periode, '2027-03-10')).toBe('ACTIVE');
    expect(etatDelegation(periode, '2027-03-20')).toBe('ACTIVE');
    expect(delegationActive(periode, '2027-03-15')).toBe(true);
  });

  it('est expirée le lendemain de sa fin — CA-2', () => {
    expect(etatDelegation(periode, '2027-03-21')).toBe('EXPIREE');
    expect(delegationActive(periode, '2027-03-21')).toBe(false);
  });

  it('la révocation l’emporte sur la date, même avant le début — CA-6', () => {
    const revoquee = { ...periode, revoqueeLe: '2027-03-01T08:00:00.000Z' };
    expect(etatDelegation(revoquee, '2027-03-05')).toBe('REVOQUEE');
    expect(etatDelegation(revoquee, '2027-03-15')).toBe('REVOQUEE');
    expect(delegationActive(revoquee, '2027-03-15')).toBe(false);
  });
});

describe('periodesSeRecouvrent et dureeEnJours — bornes incluses', () => {
  it('deux périodes qui se touchent d’un jour se recouvrent', () => {
    expect(
      periodesSeRecouvrent(
        { debut: '2027-01-01', fin: '2027-01-10' },
        { debut: '2027-01-10', fin: '2027-01-12' },
      ),
    ).toBe(true);
  });

  it('deux périodes disjointes ne se recouvrent pas, dans les deux sens', () => {
    const a = { debut: '2027-01-01', fin: '2027-01-09' };
    const b = { debut: '2027-01-10', fin: '2027-01-12' };
    expect(periodesSeRecouvrent(a, b)).toBe(false);
    expect(periodesSeRecouvrent(b, a)).toBe(false);
  });

  it('compte les jours civils, bornes incluses, à travers un changement d’heure', () => {
    expect(dureeEnJours('2027-01-01', '2027-01-01')).toBe(1);
    expect(dureeEnJours('2027-03-20', '2027-04-02')).toBe(14);
  });
});

describe('refusDeDelegation — l’ordre déclaré, du structurel au relationnel', () => {
  const nouvelle = {
    delegantUserId: A,
    delegataireUserId: B,
    debut: AUJOURDHUI,
    fin: '2027-03-15',
  };

  it('accepte une délégation sans rien en face', () => {
    expect(refusDeDelegation(nouvelle, [], AUJOURDHUI)).toBeNull();
  });

  it('refuse de se déléguer à soi-même', () => {
    expect(refusDeDelegation({ ...nouvelle, delegataireUserId: A }, [], AUJOURDHUI)).toBe(
      REFUS_DELEGATION.SOI_MEME,
    );
  });

  it('refuse une fin avant le début', () => {
    expect(
      refusDeDelegation({ ...nouvelle, debut: '2027-03-15', fin: '2027-03-12' }, [], AUJOURDHUI),
    ).toBe(REFUS_DELEGATION.DATES);
  });

  it('refuse une délégation qui commence dans le passé', () => {
    expect(refusDeDelegation({ ...nouvelle, debut: '2027-03-09' }, [], AUJOURDHUI)).toBe(
      REFUS_DELEGATION.PASSEE,
    );
  });

  it(`borne la durée à ${DUREE_DELEGATION_MAX_JOURS} jours, bornes incluses`, () => {
    // 2027-03-10 + 179 jours = 2027-09-05 : 180 jours pile, accepté.
    expect(refusDeDelegation({ ...nouvelle, fin: '2027-09-05' }, [], AUJOURDHUI)).toBeNull();
    expect(refusDeDelegation({ ...nouvelle, fin: '2027-09-06' }, [], AUJOURDHUI)).toBe(
      REFUS_DELEGATION.TROP_LONGUE,
    );
  });

  it('refuse A → B quand B a déjà délégué à C — CA-7', () => {
    const b2c = existante({ delegantUserId: B, delegataireUserId: C });
    expect(refusDeDelegation(nouvelle, [b2c], AUJOURDHUI)).toBe(REFUS_DELEGATION.CHAINE);
  });

  it('refuse B → C quand A a déjà délégué à B — CA-7', () => {
    const b2c = { delegantUserId: B, delegataireUserId: C, debut: AUJOURDHUI, fin: '2027-03-12' };
    expect(refusDeDelegation(b2c, [existante()], AUJOURDHUI)).toBe(REFUS_DELEGATION.CHAINE);
  });

  it('refuse un second remplaçant sur une période qui recouvre la première', () => {
    const a2c = { delegantUserId: A, delegataireUserId: C, debut: '2027-03-18', fin: '2027-03-25' };
    expect(refusDeDelegation(a2c, [existante()], AUJOURDHUI)).toBe(REFUS_DELEGATION.CHEVAUCHEMENT);
  });

  it('ignore une délégation révoquée et une délégation qui ne recouvre pas', () => {
    const revoquee = existante({
      delegantUserId: B,
      delegataireUserId: C,
      revoqueeLe: '2027-03-09T10:00:00.000Z',
    });
    const plusTard = existante({ debut: '2027-04-01', fin: '2027-04-10' });
    expect(refusDeDelegation(nouvelle, [revoquee, plusTard], AUJOURDHUI)).toBeNull();
  });

  it('accepte deux délégants différents vers le même délégataire', () => {
    const c2b = existante({ delegantUserId: C, delegataireUserId: B });
    expect(refusDeDelegation(nouvelle, [c2b], AUJOURDHUI)).toBeNull();
  });
});

describe('schémas d’entrée — stricts', () => {
  const ID = '01930000-0000-7000-8000-000000000001';

  it('refuse un délégant désigné par la route personnelle', () => {
    expect(
      creerDelegationSchema.safeParse({
        delegataireEmployeId: ID,
        debut: '2027-03-10',
        fin: '2027-03-12',
        delegantEmployeId: ID,
      }).success,
    ).toBe(false);
  });

  it('exige le délégant sur la route d’administration, et des dates civiles', () => {
    expect(
      creerDelegationPourAutruiSchema.safeParse({
        delegataireEmployeId: ID,
        debut: '2027-03-10',
        fin: '2027-03-12',
      }).success,
    ).toBe(false);
    expect(
      creerDelegationPourAutruiSchema.safeParse({
        delegataireEmployeId: ID,
        delegantEmployeId: ID,
        debut: '10/03/2027',
        fin: '2027-03-12',
      }).success,
    ).toBe(false);
    expect(
      creerDelegationPourAutruiSchema.safeParse({
        delegataireEmployeId: ID,
        delegantEmployeId: ID,
        debut: '2027-03-10',
        fin: '2027-03-12',
      }).success,
    ).toBe(true);
  });
});
