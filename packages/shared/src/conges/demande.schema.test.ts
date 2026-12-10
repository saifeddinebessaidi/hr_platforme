import { describe, expect, it } from 'vitest';
import {
  MOTIF_DEMANDE_MAX,
  STATUTS_DEMANDE,
  STATUTS_DEMANDE_ACTIFS,
  creerDemandeSchema,
  simulerDemandeSchema,
} from './demande.schema';

const TYPE = '0193f2a0-0000-7000-8000-000000000001';
const PERIODE = { typeCongeId: TYPE, debut: '2026-01-05', fin: '2026-01-09' };

describe('simulerDemandeSchema', () => {
  it('pose le matin et l’après-midi par défaut', () => {
    const analyse = simulerDemandeSchema.parse(PERIODE);

    expect(analyse.debutDemiJournee).toBe('MATIN');
    expect(analyse.finDemiJournee).toBe('APRES_MIDI');
  });

  it('hérite des contrôles de période de HRP-059', () => {
    // Le point du test : étendre le schéma de période ne doit pas **perdre**
    // ses refus. Une copie du contrôle aurait divergé à la première
    // correction.
    expect(
      simulerDemandeSchema.safeParse({ ...PERIODE, debut: '2026-01-09', fin: '2026-01-05' })
        .success,
    ).toBe(false);
    expect(
      simulerDemandeSchema.safeParse({ ...PERIODE, debut: '2026-01-01', fin: '2028-01-01' })
        .success,
    ).toBe(false);
    expect(
      simulerDemandeSchema.safeParse({
        ...PERIODE,
        fin: '2026-01-05',
        debutDemiJournee: 'APRES_MIDI',
        finDemiJournee: 'MATIN',
      }).success,
    ).toBe(false);
  });

  it('accepte un motif absent, vide de sens étant facultatif', () => {
    expect(simulerDemandeSchema.parse(PERIODE).motif).toBeUndefined();
    expect(simulerDemandeSchema.parse({ ...PERIODE, motif: null }).motif).toBeNull();
  });

  it('refuse un motif plus long que la borne', () => {
    const trop = 'x'.repeat(MOTIF_DEMANDE_MAX + 1);
    expect(simulerDemandeSchema.safeParse({ ...PERIODE, motif: trop }).success).toBe(false);
  });

  it('n’accepte aucun identifiant d’employé', () => {
    // `RG-SEC-02` — l'employé se déduit de la session. Une clé en trop est
    // ignorée par l'analyse, et c'est précisément ce qu'on vérifie : elle ne
    // ressort pas de l'autre côté.
    const analyse = simulerDemandeSchema.parse({ ...PERIODE, employeId: 'quelqu-un-dautre' });
    expect(analyse).not.toHaveProperty('employeId');
  });
});

describe('creerDemandeSchema', () => {
  it('accepte un justificatif, et s’en passe', () => {
    expect(creerDemandeSchema.parse(PERIODE).justificatifId).toBeUndefined();
    expect(creerDemandeSchema.parse({ ...PERIODE, justificatifId: TYPE }).justificatifId).toBe(
      TYPE,
    );
  });

  it('refuse un justificatif qui n’est pas un identifiant', () => {
    expect(
      creerDemandeSchema.safeParse({ ...PERIODE, justificatifId: 'fichier.pdf' }).success,
    ).toBe(false);
  });

  it('garde les contrôles de période après la seconde extension', () => {
    expect(
      creerDemandeSchema.safeParse({ ...PERIODE, debut: '2026-01-09', fin: '2026-01-05' }).success,
    ).toBe(false);
  });
});

describe('statuts', () => {
  it('ne retient que les statuts qui mobilisent du solde', () => {
    // `RG-CON-01` se lit contre ces deux-là : un refus ou une annulation ne
    // retient plus rien, et ne peut donc pas faire conflit.
    expect(STATUTS_DEMANDE_ACTIFS).toEqual(['EN_ATTENTE', 'VALIDEE']);
    for (const statut of STATUTS_DEMANDE_ACTIFS) expect(STATUTS_DEMANDE).toContain(statut);
  });

  it('prévoit le brouillon sans le livrer', () => {
    expect(STATUTS_DEMANDE).toContain('BROUILLON');
    expect(STATUTS_DEMANDE_ACTIFS).not.toContain('BROUILLON');
  });
});
