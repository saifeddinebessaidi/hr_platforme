import { describe, expect, it } from 'vitest';
import { annuaireQuerySchema, normaliserPourRecherche } from './annuaire.schema';

/**
 * Normalisation de la recherche (HRP-041, CA-3).
 *
 * Elle est **partagée** : la base la tient en colonne par déclencheur, l'API
 * la pose sur le terme cherché. Les deux côtés de la comparaison passent donc
 * par cette fonction, et c'est tout ce qui fait qu'ils se rencontrent.
 */
describe('normalisation de la recherche (CA-3)', () => {
  it('retire les accents et passe en minuscules', () => {
    expect(normaliserPourRecherche('Benoît ÉLOI')).toBe('benoit eloi');
  });

  it('trouve dans les deux sens : accentué comme non accentué', () => {
    // Le clavier de celui qui cherche n'est pas celui de celui qui a saisi.
    expect(normaliserPourRecherche('Benoit')).toBe(normaliserPourRecherche('Benoît'));
    expect(normaliserPourRecherche('ELOI')).toBe(normaliserPourRecherche('Éloi'));
  });

  it('resserre les espaces et taille les bords', () => {
    expect(normaliserPourRecherche('  Ben   Salah  ')).toBe('ben salah');
  });

  it('couvre les diacritiques du français', () => {
    expect(normaliserPourRecherche('àâäçéèêëîïôöùûüÿ')).toBe('aaaceeeeiioouuuy');
  });

  it('laisse un terme vide vide', () => {
    expect(normaliserPourRecherche('   ')).toBe('');
  });
});

describe('filtres de l’annuaire', () => {
  it('ouvre sur la première page, triée par nom', () => {
    expect(annuaireQuerySchema.parse({})).toMatchObject({ page: 1, tri: 'nom', sens: 'asc' });
  });

  it('refuse une colonne de tri hors de la liste close', () => {
    // La valeur vient d'un paramètre d'URL : une colonne libre serait une
    // injection, même derrière un écran qui n'en propose que trois.
    expect(annuaireQuerySchema.safeParse({ tri: 'salaire' }).success).toBe(false);
  });

  it('n’offre aucun filtre par statut', () => {
    // `CA-2` — « qui est en préavis ? » est le statut détaillé que l'annuaire
    // ne divulgue pas. Zod ignore la clé inconnue plutôt que de la retenir.
    const analyse = annuaireQuerySchema.parse({ statut: 'NOTICE' });
    expect(analyse).not.toHaveProperty('statut');
  });
});
