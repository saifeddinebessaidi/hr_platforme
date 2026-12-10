import { describe, expect, it } from 'vitest';
import { DELAI_ESCALADE_JOURS, DELAI_TRAITEMENT_JOURS } from './calendrier';
import {
  DELAI_URGENCE_JOURS,
  TYPES_RAPPEL,
  rappelsDus,
  retardDepuisLesRappels,
  type TypeRappel,
} from './rappels';

const AUJOURDHUI = '2027-06-10';

/** Une demande soumise il y a `attente` jours, qui commence dans `avant` jours. */
const demande = (attente: number, avant: number) => ({
  soumiseLe: decaler(AUJOURDHUI, -attente),
  debut: decaler(AUJOURDHUI, avant),
});

function decaler(date: string, jours: number): string {
  const [annee, mois, jour] = date.split('-').map(Number);
  return new Date(Date.UTC(annee ?? 0, (mois ?? 1) - 1, (jour ?? 1) + jours))
    .toISOString()
    .slice(0, 10);
}

describe('rappelsDus — CA-3, CA-4, CA-5', () => {
  const dus = (attente: number, avant: number): TypeRappel[] =>
    rappelsDus(demande(attente, avant), AUJOURDHUI);

  it('ne relance rien avant le délai de traitement', () => {
    expect(dus(0, 30)).toEqual([]);
    expect(dus(DELAI_TRAITEMENT_JOURS - 1, 30)).toEqual([]);
  });

  it('relance au bout de 48 h — CA-3', () => {
    expect(dus(DELAI_TRAITEMENT_JOURS, 30)).toEqual(['RELANCE']);
  });

  it('escalade au bout de cinq jours, sans cesser de relancer — CA-4', () => {
    // Les deux sortent ensemble : un serveur arrêté une semaine doit
    // rattraper en une passe, pas en trois.
    expect(dus(DELAI_ESCALADE_JOURS, 30)).toEqual(['RELANCE', 'ESCALADE']);
  });

  it('signale l’urgence sans attendre le délai de traitement — CA-5', () => {
    // Posée aujourd'hui pour après-demain : elle n'a attendu personne, et
    // elle est pourtant pressante.
    expect(DELAI_URGENCE_JOURS).toBe(2);
    expect(dus(0, DELAI_URGENCE_JOURS)).toEqual(['URGENCE']);
    expect(dus(0, DELAI_URGENCE_JOURS + 1)).toEqual([]);
  });

  it('reste urgente une fois le congé commencé', () => {
    // La tâche ne doit pas cesser de signaler ce qu'elle n'a pas réussi à
    // faire traiter à temps.
    expect(dus(0, -3)).toEqual(['URGENCE']);
  });

  it('rend les trois d’un coup quand tout est réuni', () => {
    expect(dus(DELAI_ESCALADE_JOURS, 1)).toEqual(['RELANCE', 'URGENCE', 'ESCALADE']);
  });

  it('ne rend que des types du vocabulaire', () => {
    const connus: readonly string[] = TYPES_RAPPEL;
    for (const type of dus(DELAI_ESCALADE_JOURS, 1)) expect(connus).toContain(type);
  });

  it('accepte un horodatage complet de soumission', () => {
    expect(
      rappelsDus({ soumiseLe: '2027-06-08T23:59:00.000Z', debut: '2027-07-01' }, AUJOURDHUI),
    ).toEqual(['RELANCE']);
  });
});

describe('retardDepuisLesRappels — pont avec LEA-DSH-001', () => {
  it('traduit les rappels dans le vocabulaire du tableau de bord', () => {
    expect(retardDepuisLesRappels([])).toBe('AUCUN');
    expect(retardDepuisLesRappels(['URGENCE'])).toBe('AUCUN');
    expect(retardDepuisLesRappels(['RELANCE'])).toBe('RELANCE');
    expect(retardDepuisLesRappels(['RELANCE', 'ESCALADE'])).toBe('ESCALADE');
  });
});
