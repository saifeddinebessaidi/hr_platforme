import { describe, expect, it } from 'vitest';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import {
  DESTINATAIRES_MAX,
  PERMISSION_DE_LA_PORTE,
  REFUS_PLANIFICATION,
  derniereEcheance,
  periodeCouverte,
  pieceJointePour,
  planificationRapportSchema,
  porteDuDestinataire,
  prochaineEcheance,
  type ReglePlanification,
} from './planification';

/**
 * Rapports planifiés (`HRP-129`) — ce qui se décide sans la base.
 *
 * Les dates de référence sont écrites en dur et vérifiées à la main : le
 * 11 décembre 2026 est un vendredi, le 7 un lundi.
 */

const UN = '01930000-0000-7000-8000-000000000001';
const DEUX = '01930000-0000-7000-8000-000000000002';

const detenant =
  (...permissions: Permission[]) =>
  (permission: Permission) =>
    permissions.includes(permission);

const regle = (
  periodicite: ReglePlanification['periodicite'],
  jourExecution: number,
): ReglePlanification => ({ periodicite, jourExecution });

/** Les règles nommées par les refus du schéma, à plat. */
const regles = (entree: unknown): unknown[] => {
  const resultat = planificationRapportSchema.safeParse(entree);
  if (resultat.success) return [];
  return resultat.error.issues.map(
    (issue) => (issue as { params?: { rule?: string } }).params?.rule ?? issue.message,
  );
};

const SAISIE = {
  indicateur: 'effectif',
  periodicite: 'MENSUELLE',
  jourExecution: 3,
  destinataires: [UN],
};

describe('HRP-129 — échéances (unitaire : « calcul des échéances »)', () => {
  it('hebdomadaire : la dernière échéance atteinte, le jour même compris', () => {
    expect(derniereEcheance(regle('HEBDOMADAIRE', 1), '2026-12-11')).toBe('2026-12-07');
    expect(derniereEcheance(regle('HEBDOMADAIRE', 5), '2026-12-11')).toBe('2026-12-11');
    // Dimanche (7) un vendredi : celui d'avant.
    expect(derniereEcheance(regle('HEBDOMADAIRE', 7), '2026-12-11')).toBe('2026-12-06');
  });

  it('mensuelle : ce mois-ci si atteint, le mois d’avant sinon — l’année se franchit', () => {
    expect(derniereEcheance(regle('MENSUELLE', 3), '2026-12-11')).toBe('2026-12-03');
    expect(derniereEcheance(regle('MENSUELLE', 15), '2026-12-11')).toBe('2026-11-15');
    expect(derniereEcheance(regle('MENSUELLE', 15), '2026-01-10')).toBe('2025-12-15');
    expect(derniereEcheance(regle('MENSUELLE', 11), '2026-12-11')).toBe('2026-12-11');
  });

  it('trimestrielle : au premier mois du trimestre, l’année se franchit', () => {
    expect(derniereEcheance(regle('TRIMESTRIELLE', 5), '2026-12-11')).toBe('2026-10-05');
    expect(derniereEcheance(regle('TRIMESTRIELLE', 5), '2026-10-02')).toBe('2026-07-05');
    expect(derniereEcheance(regle('TRIMESTRIELLE', 5), '2026-01-02')).toBe('2025-10-05');
  });

  it('« atteinte, pas égale » : un serveur arrêté rattrape la seule dernière échéance', () => {
    // Arrêté du 30 novembre au 11 décembre : seule l'échéance du 3 décembre
    // est rattrapée, pas celle du 3 novembre (HRP-046).
    expect(derniereEcheance(regle('MENSUELLE', 3), '2026-12-11')).toBe('2026-12-03');
  });

  it('la prochaine échéance : le jour même si c’en est une, la suivante sinon', () => {
    expect(prochaineEcheance(regle('HEBDOMADAIRE', 5), '2026-12-11')).toBe('2026-12-11');
    expect(prochaineEcheance(regle('HEBDOMADAIRE', 1), '2026-12-11')).toBe('2026-12-14');
    expect(prochaineEcheance(regle('MENSUELLE', 3), '2026-12-11')).toBe('2027-01-03');
    expect(prochaineEcheance(regle('TRIMESTRIELLE', 5), '2026-12-11')).toBe('2027-01-05');
  });

  it('la période couverte est la précédente, complète, bornes incluses', () => {
    // Semaine ISO précédente : lundi 30 novembre → dimanche 6 décembre.
    expect(periodeCouverte(regle('HEBDOMADAIRE', 1), '2026-12-07')).toEqual({
      debut: '2026-11-30',
      fin: '2026-12-06',
    });
    // Un envoi du vendredi parle aussi de la semaine d'avant.
    expect(periodeCouverte(regle('HEBDOMADAIRE', 5), '2026-12-11')).toEqual({
      debut: '2026-11-30',
      fin: '2026-12-06',
    });
    expect(periodeCouverte(regle('MENSUELLE', 3), '2026-03-03')).toEqual({
      debut: '2026-02-01',
      fin: '2026-02-28',
    });
    expect(periodeCouverte(regle('MENSUELLE', 3), '2026-01-03')).toEqual({
      debut: '2025-12-01',
      fin: '2025-12-31',
    });
    expect(periodeCouverte(regle('TRIMESTRIELLE', 5), '2026-10-05')).toEqual({
      debut: '2026-07-01',
      fin: '2026-09-30',
    });
    expect(periodeCouverte(regle('TRIMESTRIELLE', 5), '2026-01-05')).toEqual({
      debut: '2025-10-01',
      fin: '2025-12-31',
    });
  });
});

describe('HRP-129 — la forme d’une planification', () => {
  it('pose les défauts : lien seul, aucun filtre', () => {
    const lu = planificationRapportSchema.parse(SAISIE);
    expect(lu.format).toBe('LIEN');
    expect(lu.departementId).toBeNull();
    expect(lu.siteId).toBeNull();
  });

  it('CA-4 — une adresse est refusée par sa propre règle, pas comme un identifiant mal formé', () => {
    expect(regles({ ...SAISIE, destinataires: ['externe@exemple.tn'] })).toEqual([
      REFUS_PLANIFICATION.DESTINATAIRE_EXTERNE,
    ]);
    expect(regles({ ...SAISIE, destinataires: ['pas-un-identifiant'] })).toEqual([
      'Identifiant de compte invalide.',
    ]);
  });

  it('refuse un destinataire en double, une liste vide et une liste trop longue', () => {
    expect(regles({ ...SAISIE, destinataires: [UN, UN] })).toEqual([
      REFUS_PLANIFICATION.DESTINATAIRES_EN_DOUBLE,
    ]);
    expect(regles({ ...SAISIE, destinataires: [] })).toHaveLength(1);
    const trop = Array.from(
      { length: DESTINATAIRES_MAX + 1 },
      (_, i) => `01930000-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    expect(regles({ ...SAISIE, destinataires: trop })).toHaveLength(1);
    expect(regles({ ...SAISIE, destinataires: [UN, DEUX] })).toEqual([]);
  });

  it('le jour d’exécution : 1–7 en hebdomadaire, 1–28 sinon', () => {
    expect(regles({ ...SAISIE, periodicite: 'HEBDOMADAIRE', jourExecution: 8 })).toEqual([
      REFUS_PLANIFICATION.JOUR_HORS_SEMAINE,
    ]);
    expect(regles({ ...SAISIE, periodicite: 'HEBDOMADAIRE', jourExecution: 7 })).toEqual([]);
    expect(regles({ ...SAISIE, jourExecution: 28 })).toEqual([]);
    expect(regles({ ...SAISIE, jourExecution: 29 })).toHaveLength(1);
    expect(regles({ ...SAISIE, jourExecution: 0 })).toHaveLength(1);
  });

  it('`.strict()` refuse un champ inconnu plutôt que de l’ignorer', () => {
    expect(regles({ ...SAISIE, adresses: ['a@b.tn'] })).toHaveLength(1);
  });
});

describe('HRP-129 — CA-2, la porte du destinataire', () => {
  it('RH d’abord, équipe sinon, rien sans l’une ni l’autre', () => {
    expect(
      porteDuDestinataire(
        'effectif',
        detenant(PERMISSIONS.RAPPORTS_RH_CONSULTER, PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER),
      ),
    ).toBe('RH');
    expect(porteDuDestinataire('effectif', detenant(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER))).toBe(
      'EQUIPE',
    );
    expect(porteDuDestinataire('effectif', detenant())).toBeNull();
  });

  it('la permission propre de l’indicateur est exigée par-dessus la porte', () => {
    expect(
      porteDuDestinataire('distribution_scores', detenant(PERMISSIONS.RAPPORTS_RH_CONSULTER)),
    ).toBeNull();
    expect(
      porteDuDestinataire(
        'distribution_scores',
        detenant(PERMISSIONS.RAPPORTS_RH_CONSULTER, PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER),
      ),
    ).toBe('RH');
  });

  it('chaque porte a sa permission de lecture', () => {
    expect(PERMISSION_DE_LA_PORTE).toEqual({
      RH: PERMISSIONS.RAPPORTS_RH_CONSULTER,
      EQUIPE: PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER,
    });
  });
});

describe('HRP-129 — CA-5, la pièce jointe exige ses trois conditions', () => {
  const exporte = detenant(PERMISSIONS.RAPPORTS_RH_EXPORTER);

  it('format CSV, entreprise qui l’autorise, porte RH et droit d’exporter', () => {
    expect(pieceJointePour('CSV', true, 'RH', exporte)).toBe(true);
  });

  it('une seule condition manquante suffit à n’envoyer que le lien', () => {
    expect(pieceJointePour('LIEN', true, 'RH', exporte)).toBe(false);
    expect(pieceJointePour('CSV', false, 'RH', exporte)).toBe(false);
    // Un manager n'exporte pas (HRP-097) : jamais de pièce jointe par sa porte.
    expect(pieceJointePour('CSV', true, 'EQUIPE', exporte)).toBe(false);
    expect(pieceJointePour('CSV', true, 'RH', detenant())).toBe(false);
  });
});
