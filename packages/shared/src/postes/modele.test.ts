import { describe, expect, it } from 'vitest';
import {
  MODELE_POSTE_CHOISISSABLE_PAR_STATUT,
  MODELE_POSTE_MODIFIABLE_PAR_STATUT,
  STATUTS_MODELE_POSTE,
  delaiMoyenEnCentiemesDeJour,
  delaiRecrutementEnCentiemes,
  motifLectureSeuleModelePoste,
  prochaineVersionModele,
} from './modele';
import {
  creerModelePosteSchema,
  dupliquerModelePosteSchema,
  listerModelesPosteSchema,
} from './modele.schema';
import { appliquerModelePoste, type ContenuModelePoste } from './pre-remplissage';
import type { CreerDemandePosteInput } from './demande.schema';

/**
 * Modèles de fiches de poste (`HRP-109`, `EXI-POS-02`).
 *
 * Ce qui se décide sans base se décide ici : les deux tables de statut, le
 * motif de lecture seule (`CA-7`), le rang d'une version (`CA-2`), le délai
 * moyen (`CA-5`) et la copie elle-même (`CA-1`). La suite d'intégration
 * (`modeles.int.spec.ts`) rejoue ensuite tout par le contrôleur.
 */

const COMPETENCE_A = '01930000-0000-7000-8000-00000000c0a1';
const COMPETENCE_B = '01930000-0000-7000-8000-00000000c0b2';
const JOUR = 24 * 60 * 60 * 1000;

describe('statuts d’un modèle de fiche de poste — HRP-109', () => {
  it('seul un brouillon s’écrit (CA-2)', () => {
    expect(STATUTS_MODELE_POSTE.filter((s) => MODELE_POSTE_MODIFIABLE_PAR_STATUT[s])).toEqual([
      'BROUILLON',
    ]);
  });

  it('seul un modèle publié se propose à une demande (CA-4)', () => {
    expect(STATUTS_MODELE_POSTE.filter((s) => MODELE_POSTE_CHOISISSABLE_PAR_STATUT[s])).toEqual([
      'PUBLIE',
    ]);
  });

  it('les deux tables sont totales : un statut ajouté demain exige une décision', () => {
    for (const statut of STATUTS_MODELE_POSTE) {
      expect(typeof MODELE_POSTE_MODIFIABLE_PAR_STATUT[statut]).toBe('boolean');
      expect(typeof MODELE_POSTE_CHOISISSABLE_PAR_STATUT[statut]).toBe('boolean');
    }
  });
});

describe('motif de lecture seule — HRP-109, CA-7', () => {
  it('le droit l’emporte sur le statut', () => {
    for (const statut of STATUTS_MODELE_POSTE) {
      expect(motifLectureSeuleModelePoste(statut, false)).toBe('DROIT_MANQUANT');
    }
  });

  it('avec le droit : brouillon ouvert, publié et archivé fermés pour deux raisons distinctes', () => {
    expect(motifLectureSeuleModelePoste('BROUILLON', true)).toBeNull();
    expect(motifLectureSeuleModelePoste('PUBLIE', true)).toBe('MODELE_PUBLIE');
    expect(motifLectureSeuleModelePoste('ARCHIVE', true)).toBe('MODELE_ARCHIVE');
  });
});

describe('versionnement — HRP-109, CA-2', () => {
  it('le rang suit le maximum de la lignée, jamais la version dont on part', () => {
    expect(prochaineVersionModele(1)).toBe(2);
    // Versionner la v1 quand la v3 existe donne la v4, pas une seconde v2.
    expect(prochaineVersionModele(3)).toBe(4);
  });
});

describe('délai de recrutement — HRP-109, CA-5', () => {
  const soumise = new Date('2026-03-01T00:00:00.000Z');

  it('se compte de la soumission à la clôture, en centièmes de jour entiers', () => {
    expect(delaiRecrutementEnCentiemes(soumise, new Date(soumise.getTime() + 10 * JOUR))).toBe(
      1000,
    );
    expect(delaiRecrutementEnCentiemes(soumise, new Date(soumise.getTime() + JOUR / 2))).toBe(50);
  });

  it('sans soumission, sans clôture ou à rebours : aucun délai', () => {
    expect(delaiRecrutementEnCentiemes(null, soumise)).toBeNull();
    expect(delaiRecrutementEnCentiemes(soumise, null)).toBeNull();
    expect(delaiRecrutementEnCentiemes(soumise, new Date(soumise.getTime() - JOUR))).toBeNull();
  });

  it('rien de pourvu n’est pas zéro', () => {
    expect(delaiMoyenEnCentiemesDeJour([])).toBeNull();
  });

  it('la moyenne reste entière, arrondie loin de zéro', () => {
    expect(delaiMoyenEnCentiemesDeJour([1000, 2000])).toBe(1500);
    // 1000 + 1001 = 2001 / 2 = 1000,5 → 1001.
    expect(delaiMoyenEnCentiemesDeJour([1000, 1001])).toBe(1001);
    expect(Number.isInteger(delaiMoyenEnCentiemesDeJour([1, 1, 2]))).toBe(true);
  });
});

describe('copie d’un modèle dans une demande — HRP-109, CA-1', () => {
  const modele: ContenuModelePoste = {
    intitule: 'Développeur back-end',
    missions: 'Concevoir et maintenir les services.',
    experienceMinAnnees: 3,
    competences: [
      { competenceId: COMPETENCE_A, exigence: 'REQUISE', niveauMin: 3 },
      { competenceId: COMPETENCE_B, exigence: 'SOUHAITEE', niveauMin: 2 },
    ],
  };

  const saisie = (surcharge: Partial<CreerDemandePosteInput> = {}): CreerDemandePosteInput => ({
    intitule: '',
    departementId: '01930000-0000-7000-8000-0000000000d1',
    managerRecruteurId: '01930000-0000-7000-8000-0000000000e1',
    typeContrat: 'CDI',
    motif: 'CREATION',
    competences: [],
    ...surcharge,
  });

  it('remplit ce qui est vide', () => {
    const demande = appliquerModelePoste(modele, saisie({ missions: '   ' }));

    expect(demande.intitule).toBe(modele.intitule);
    expect(demande.missions).toBe(modele.missions);
    expect(demande.experienceMinAnnees).toBe(3);
    expect(demande.competences).toEqual(modele.competences);
  });

  it('le modèle cède, la saisie l’emporte', () => {
    const competences = [
      { competenceId: COMPETENCE_B, exigence: 'REQUISE' as const, niveauMin: 4 },
    ];
    const demande = appliquerModelePoste(
      modele,
      saisie({
        intitule: 'Lead back-end',
        missions: 'Encadrer.',
        experienceMinAnnees: 0,
        competences,
      }),
    );

    expect(demande.intitule).toBe('Lead back-end');
    expect(demande.missions).toBe('Encadrer.');
    // Zéro est une valeur saisie, pas une absence.
    expect(demande.experienceMinAnnees).toBe(0);
    expect(demande.competences).toBe(competences);
  });

  it('ne touche à rien d’autre que les quatre champs copiés', () => {
    const entree = saisie({ budgetMin: '30000', dateSouhaitee: '2027-01-04' });
    const demande = appliquerModelePoste(modele, entree);

    expect(demande.budgetMin).toBe('30000');
    expect(demande.dateSouhaitee).toBe('2027-01-04');
    expect(demande.departementId).toBe(entree.departementId);
  });

  it('la copie est indépendante : modifier l’une ne touche pas l’autre', () => {
    const source = structuredClone(modele) as ContenuModelePoste & {
      competences: { competenceId: string; exigence: 'REQUISE' | 'SOUHAITEE'; niveauMin: number }[];
    };
    const demande = appliquerModelePoste(source, saisie());

    expect(demande.competences).not.toBe(source.competences);
    demande.competences[0]!.niveauMin = 5;
    source.competences[1]!.niveauMin = 4;
    source.missions = 'Réécrite après coup.';

    expect(source.competences[0]!.niveauMin).toBe(3);
    expect(demande.competences[1]!.niveauMin).toBe(2);
    expect(demande.missions).toBe(modele.missions);
  });

  it('ne modifie pas la saisie reçue', () => {
    const entree = saisie();
    appliquerModelePoste(modele, entree);
    expect(entree.intitule).toBe('');
    expect(entree.competences).toEqual([]);
  });
});

describe('schémas — HRP-109', () => {
  const corps = { intitule: 'Développeur back-end', competences: [] };

  it('refusent un champ inconnu plutôt que de l’ignorer', () => {
    expect(creerModelePosteSchema.safeParse({ ...corps, version: 3 }).success).toBe(false);
    expect(creerModelePosteSchema.safeParse({ ...corps, statut: 'PUBLIE' }).success).toBe(false);
    expect(listerModelesPosteSchema.safeParse({ ligneeId: 'x' }).success).toBe(false);
  });

  it('dupliquer exige un nom, versionner n’en a pas besoin (CA-3)', () => {
    expect(dupliquerModelePosteSchema.safeParse({}).success).toBe(false);
    expect(dupliquerModelePosteSchema.safeParse({ intitule: 'Chef de projet' }).success).toBe(true);
  });

  it('une exigence porte un niveau entier positif', () => {
    const exigence = (niveauMin: number) => ({
      ...corps,
      competences: [{ competenceId: COMPETENCE_A, exigence: 'REQUISE', niveauMin }],
    });
    expect(creerModelePosteSchema.safeParse(exigence(0)).success).toBe(false);
    expect(creerModelePosteSchema.safeParse(exigence(2.5)).success).toBe(false);
    expect(creerModelePosteSchema.safeParse(exigence(3)).success).toBe(true);
  });
});
