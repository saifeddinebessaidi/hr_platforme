import { describe, expect, it } from 'vitest';
import {
  CATEGORIES_DOCUMENT,
  estExpire,
  grouperParCategorie,
  type DocumentFiche,
} from './document.schema';

/**
 * Présentation des documents de l'employé (HRP-073, `CA-1`, `CA-6`).
 *
 * L'écran ne décide ni de l'ordre ni de ce qui est expiré : les deux se
 * décident ici, et s'éprouvent sans navigateur.
 */

const document = (modifications: Partial<DocumentFiche> = {}): DocumentFiche => ({
  id: 'f-1',
  employeId: 'e-1',
  titre: 'Contrat',
  categorie: 'CONTRAT',
  sensibilite: 'NORMAL',
  visibleParEmploye: true,
  partageAvecLeManager: false,
  dateExpiration: null,
  joursAvantExpiration: null,
  nomFichier: 'contrat.pdf',
  taille: 1024,
  deposeLe: '2027-01-01T08:00:00.000Z',
  deposantUserId: null,
  ...modifications,
});

describe('grouperParCategorie — CA-1', () => {
  it('suit l’ordre du catalogue, pas l’alphabet', () => {
    const groupes = grouperParCategorie([
      document({ id: 'a', categorie: 'ATTESTATION' }),
      document({ id: 'c', categorie: 'CONTRAT' }),
      document({ id: 'd', categorie: 'DIPLOME' }),
    ]);

    expect(groupes.map((groupe) => groupe.categorie)).toEqual([
      'CONTRAT',
      'ATTESTATION',
      'DIPLOME',
    ]);
  });

  it('écarte les catégories vides', () => {
    const groupes = grouperParCategorie([document()]);

    expect(groupes).toHaveLength(1);
    expect(groupes.length).toBeLessThan(CATEGORIES_DOCUMENT.length);
  });

  it('met les plus récents en tête de chaque catégorie', () => {
    const groupes = grouperParCategorie([
      document({ id: 'vieux', deposeLe: '2026-01-01T08:00:00.000Z' }),
      document({ id: 'recent', deposeLe: '2027-06-01T08:00:00.000Z' }),
    ]);

    expect(groupes[0]?.documents.map((d) => d.id)).toEqual(['recent', 'vieux']);
  });

  it('ne perd aucun document', () => {
    const tous = CATEGORIES_DOCUMENT.map((categorie) => document({ id: categorie, categorie }));
    const groupes = grouperParCategorie(tous);

    expect(groupes.flatMap((groupe) => groupe.documents)).toHaveLength(tous.length);
  });

  it('rend une liste vide pour une liste vide — CA-5', () => {
    // Et non un groupe vide par catégorie, qui ferait un écran plein de
    // titres sans rien dessous.
    expect(grouperParCategorie([])).toEqual([]);
  });
});

describe('estExpire — CA-6', () => {
  it.each([
    [null, false],
    [30, false],
    [0, false],
    [-1, true],
  ])('joursAvantExpiration %s', (jours, attendu) => {
    expect(estExpire({ joursAvantExpiration: jours })).toBe(attendu);
  });

  it('n’écarte pas le document expiré du regroupement', () => {
    // Signalé, jamais masqué : une attestation périmée reste la preuve de ce
    // qu'elle atteste.
    const groupes = grouperParCategorie([document({ joursAvantExpiration: -10 })]);
    expect(groupes[0]?.documents).toHaveLength(1);
  });
});
