import { describe, expect, it } from 'vitest';
import {
  MOTIFS_LECTURE_SEULE,
  SECTION_CHAMPS_PERSONNALISES,
  formulaireMesInformations,
  modifierMesInformationsSchema,
} from './informations';
import {
  CHAMPS_EMPLOYE_OUVRABLES,
  champsRefusesPourEmploye,
  type ChampPersonnaliseFiche,
  type PerimetreModifiableEmploye,
} from '../employes/champs.schema';

/**
 * Construction du formulaire de `EMP-ESP-002` (HRP-070, `CA-1`, `CA-3`,
 * `CA-5`).
 *
 * Ce qui s'éprouve ici n'est pas l'affichage mais **l'accord entre ce que
 * l'écran propose et ce que la garde acceptera** : un champ montré modifiable
 * et refusé à l'enregistrement est la pire des deux situations.
 */

const champ = (modifications: Partial<ChampPersonnaliseFiche> = {}): ChampPersonnaliseFiche => ({
  id: 'c-1',
  code: 'TAILLE_TSHIRT',
  libelle: 'Taille de t-shirt',
  type: 'LIST',
  obligatoire: false,
  sensible: false,
  modifiableParEmploye: true,
  valeursPossibles: ['S', 'M', 'L'],
  ordre: 0,
  statut: 'ACTIVE',
  ...modifications,
});

const perimetre = (
  modifications: Partial<PerimetreModifiableEmploye> = {},
): PerimetreModifiableEmploye => ({
  champsStandard: [],
  champsPersonnalises: [],
  ...modifications,
});

const tous = (sections: readonly { champs: readonly { cle: string }[] }[]): string[] =>
  sections.flatMap((section) => section.champs.map((c) => c.cle));

const trouver = (
  sections: ReturnType<typeof formulaireMesInformations>,
  cle: string,
): { modifiable: boolean; motif: string | null } => {
  const trouve = sections.flatMap((section) => section.champs).find((c) => c.cle === cle);
  if (!trouve) throw new Error(`champ absent du formulaire : ${cle}`);
  return trouve;
};

describe('formulaireMesInformations — CA-1', () => {
  it('ouvre téléphone, adresse et contact d’urgence quand l’entreprise les a ouverts', () => {
    const sections = formulaireMesInformations(
      perimetre({ champsStandard: ['telephone', 'adresse', 'contactUrgenceNom'] }),
      [],
    );

    expect(trouver(sections, 'telephone').modifiable).toBe(true);
    expect(trouver(sections, 'adresse').modifiable).toBe(true);
    expect(trouver(sections, 'contactUrgenceNom').modifiable).toBe(true);
  });

  it('laisse poste, manager, département, grade et statut en lecture seule', () => {
    // Même avec un périmètre qui prétendrait les ouvrir : la liste noire est
    // absolue (`RG-EMP-04`), et le périmètre reçu l'a déjà retirée.
    const sections = formulaireMesInformations(perimetre({ champsStandard: [] }), []);

    for (const cle of ['poste', 'manager', 'departement', 'grade', 'statut']) {
      expect(trouver(sections, cle)).toMatchObject({
        modifiable: false,
        motif: MOTIFS_LECTURE_SEULE.RESERVE_RH,
      });
    }
  });

  it('montre l’ensemble du dossier, pas seulement ce qui se modifie — EXI-ESP-02', () => {
    const cles = tous(formulaireMesInformations(perimetre(), []));

    expect(cles).toContain('matricule');
    expect(cles).toContain('poste');
    expect(cles).toContain('dateEmbauche');
  });
});

describe('formulaireMesInformations — CA-3 : un champ fermé dit pourquoi', () => {
  it('distingue le définitif du configurable', () => {
    const sections = formulaireMesInformations(perimetre(), []);

    // Ouvrable mais non ouvert : l'entreprise peut changer d'avis.
    expect(trouver(sections, 'telephone').motif).toBe(MOTIFS_LECTURE_SEULE.NON_OUVERT);
    // Réservé : aucune configuration ne l'ouvrira.
    expect(trouver(sections, 'poste').motif).toBe(MOTIFS_LECTURE_SEULE.RESERVE_RH);
  });

  it('n’attribue aucun motif à un champ ouvert', () => {
    const sections = formulaireMesInformations(perimetre({ champsStandard: ['ville'] }), []);
    expect(trouver(sections, 'ville')).toMatchObject({ modifiable: true, motif: null });
  });
});

describe('formulaireMesInformations — CA-5 : champs personnalisés', () => {
  it('porte le type et les valeurs déclarées', () => {
    const sections = formulaireMesInformations(
      perimetre({ champsPersonnalises: ['TAILLE_TSHIRT'] }),
      [champ()],
    );

    const section = sections.find((s) => s.id === SECTION_CHAMPS_PERSONNALISES);
    expect(section?.champs[0]).toEqual({
      cle: 'TAILLE_TSHIRT',
      modifiable: true,
      motif: null,
      type: 'LIST',
      obligatoire: false,
      valeursPossibles: ['S', 'M', 'L'],
      libelle: 'Taille de t-shirt',
    });
  });

  it('écarte les champs archivés : ils ne se saisissent plus', () => {
    const sections = formulaireMesInformations(perimetre(), [champ({ statut: 'ARCHIVED' })]);
    expect(sections.some((s) => s.id === SECTION_CHAMPS_PERSONNALISES)).toBe(false);
  });

  it('n’ajoute pas de section vide quand l’entreprise n’a déclaré aucun champ', () => {
    expect(formulaireMesInformations(perimetre(), []).map((s) => s.id)).not.toContain(
      SECTION_CHAMPS_PERSONNALISES,
    );
  });
});

describe('le formulaire et la garde disent la même chose', () => {
  /*
   * L'invariant qui compte : tout champ proposé comme modifiable est accepté
   * par la fonction que la garde appelle, et tout champ proposé en lecture
   * seule en est refusé. Les deux règles vivent à deux endroits, elles sont
   * donc tenues face à face.
   */
  it.each([
    [['telephone', 'ville'], ['TAILLE_TSHIRT']],
    [[], []],
    [[...CHAMPS_EMPLOYE_OUVRABLES], ['TAILLE_TSHIRT']],
  ])('périmètre %j / %j', (champsStandard, champsPersonnalises) => {
    const config = perimetre({ champsStandard, champsPersonnalises });
    const sections = formulaireMesInformations(config, [champ()]);

    for (const section of sections) {
      for (const colonne of section.champs) {
        const refuse = champsRefusesPourEmploye([colonne.cle], config).length > 0;
        expect(refuse).toBe(!colonne.modifiable);
      }
    }
  });
});

describe('modifierMesInformationsSchema', () => {
  it('accepte une coordonnée seule', () => {
    expect(modifierMesInformationsSchema.safeParse({ telephone: '+216 20 000 000' }).success).toBe(
      true,
    );
  });

  it('refuse une clé hors du vocabulaire — le poste n’y figure pas', () => {
    // La garde répond 403 avant d'en arriver là (`CA-2`) ; le schéma est le
    // second filet, pas le premier.
    expect(modifierMesInformationsSchema.safeParse({ poste: 'Directeur' }).success).toBe(false);
  });

  it('accepte les valeurs de champs personnalisés en bloc', () => {
    const resultat = modifierMesInformationsSchema.safeParse({
      champsPersonnalises: { TAILLE_TSHIRT: 'M' },
    });
    expect(resultat.success).toBe(true);
  });
});
