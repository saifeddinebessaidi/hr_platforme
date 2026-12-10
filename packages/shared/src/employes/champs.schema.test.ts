import { describe, expect, it } from 'vitest';
import {
  CHAMPS_EMPLOYE_OUVRABLES,
  CHAMPS_RESERVES_RH,
  REFUS_CHAMPS,
  champsLisibles,
  champsModifiablesEmployeSchema,
  champsRefusesPourEmploye,
  creerChampPersonnaliseSchema,
  estChampOuvrable,
  estChampReserveRh,
  modifierChampPersonnaliseSchema,
  perimetreEffectif,
  schemaValeursChamps,
  valeursLisibles,
  type ChampPersonnaliseFiche,
} from './champs.schema';

/**
 * Liste blanche et champs personnalisés (HRP-035).
 *
 * Ce fichier éprouve **sans base** ce qui décide du refus : la liste noire
 * absolue (`CA-3`), le périmètre vide par défaut (`CA-1`) et le schéma
 * construit depuis la configuration (`CA-4`). Le 403 de `CA-2` se vérifie
 * ensuite sur l'API, mais la règle qu'il applique est ici.
 */

const champ = (surcharge: Partial<ChampPersonnaliseFiche> = {}): ChampPersonnaliseFiche => ({
  id: '0192f000-0000-7000-8000-000000000001',
  code: 'TAILLE_TSHIRT',
  libelle: 'Taille de t-shirt',
  type: 'TEXT',
  obligatoire: false,
  sensible: false,
  modifiableParEmploye: false,
  valeursPossibles: [],
  ordre: 0,
  statut: 'ACTIVE',
  ...surcharge,
});

describe('liste noire absolue (CA-3)', () => {
  it('réserve aux RH le poste, le manager, le salaire et le statut', () => {
    for (const cle of ['poste', 'managerId', 'salaire', 'statut']) {
      expect(estChampReserveRh(cle)).toBe(true);
      expect(estChampOuvrable(cle)).toBe(false);
    }
  });

  it('connaît les variantes de nom plutôt qu’une seule orthographe', () => {
    // Une garde qui ne connaîtrait que `managerId` laisserait passer
    // `manager` — et le dossier changerait de manager par la petite porte.
    for (const cle of ['manager', 'posteId', 'gradeId', 'departement', 'salaireBrut']) {
      expect(estChampReserveRh(cle)).toBe(true);
    }
  });

  it('n’inscrit aucun champ réservé au catalogue des ouvrables', () => {
    const intersection = CHAMPS_EMPLOYE_OUVRABLES.filter((cle) =>
      (CHAMPS_RESERVES_RH as readonly string[]).includes(cle),
    );

    expect(intersection).toEqual([]);
  });

  it('refuse d’ajouter un champ réservé à la liste blanche, en le nommant', () => {
    const resultat = champsModifiablesEmployeSchema.safeParse({
      champs: ['telephone', 'poste'],
    });

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues.map((probleme) => probleme.message)).toContain(
      REFUS_CHAMPS.CHAMP_RESERVE_RH,
    );
  });

  it('distingue « réservé aux RH » de « champ inconnu »', () => {
    const resultat = champsModifiablesEmployeSchema.safeParse({ champs: ['lubie'] });

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(REFUS_CHAMPS.CHAMP_INCONNU);
  });

  it('accepte un champ ouvrable, dédoublonné et ordonné', () => {
    const resultat = champsModifiablesEmployeSchema.parse({
      champs: ['ville', 'telephone', 'telephone'],
    });

    expect(resultat.champs).toEqual(['telephone', 'ville']);
  });
});

describe('périmètre d’un employé (CA-1)', () => {
  it('refuse tout par défaut', () => {
    const refuses = champsRefusesPourEmploye(['telephone', 'adresse'], {
      champsStandard: [],
      champsPersonnalises: [],
    });

    expect(refuses).toEqual([
      { champ: 'telephone', motif: REFUS_CHAMPS.CHAMP_NON_MODIFIABLE },
      { champ: 'adresse', motif: REFUS_CHAMPS.CHAMP_NON_MODIFIABLE },
    ]);
  });

  it('laisse passer ce que l’entreprise a ouvert, et rien d’autre', () => {
    const refuses = champsRefusesPourEmploye(['telephone', 'ville'], {
      champsStandard: ['telephone'],
      champsPersonnalises: [],
    });

    expect(refuses).toEqual([{ champ: 'ville', motif: REFUS_CHAMPS.CHAMP_NON_MODIFIABLE }]);
  });

  it('CA-2 — refuse le poste même lorsque tout le reste est ouvert', () => {
    const refuses = champsRefusesPourEmploye(['poste'], {
      champsStandard: [...CHAMPS_EMPLOYE_OUVRABLES],
      champsPersonnalises: [],
    });

    expect(refuses).toEqual([{ champ: 'poste', motif: REFUS_CHAMPS.CHAMP_RESERVE_RH }]);
  });

  it('CA-3 — reste un refus si la liste noire a fui jusqu’en base', () => {
    // Le périmètre est ici volontairement corrompu : une ligne entrée par un
    // autre chemin que l'écran. La garde ne la croit pas.
    const refuses = champsRefusesPourEmploye(['salaire'], {
      champsStandard: ['salaire'],
      champsPersonnalises: ['salaire'],
    });

    expect(refuses).toEqual([{ champ: 'salaire', motif: REFUS_CHAMPS.CHAMP_RESERVE_RH }]);
  });

  it('nomme tous les champs refusés, pas seulement le premier', () => {
    const refuses = champsRefusesPourEmploye(['poste', 'salaire', 'lubie'], {
      champsStandard: [],
      champsPersonnalises: [],
    });

    expect(refuses.map((refus) => refus.champ)).toEqual(['poste', 'salaire', 'lubie']);
  });
});

describe('périmètre effectif', () => {
  it('écarte les champs archivés, non ouverts ou sensibles', () => {
    const perimetre = perimetreEffectif(
      ['telephone', 'poste'],
      [
        champ({ code: 'OUVERT', modifiableParEmploye: true }),
        champ({ code: 'ARCHIVE', modifiableParEmploye: true, statut: 'ARCHIVED' }),
        champ({ code: 'FERME' }),
        champ({ code: 'SENSIBLE', modifiableParEmploye: true, sensible: true }),
      ],
    );

    expect(perimetre.champsStandard).toEqual(['telephone']);
    expect(perimetre.champsPersonnalises).toEqual(['OUVERT']);
  });
});

describe('schéma construit depuis la configuration (CA-4)', () => {
  it('refuse une valeur hors de la liste à choix', () => {
    const schema = schemaValeursChamps([
      champ({ code: 'CONTRAT', type: 'LIST', valeursPossibles: ['CDI', 'CDD'] }),
    ]);

    expect(schema.safeParse({ CONTRAT: 'CDI' }).success).toBe(true);
    expect(schema.safeParse({ CONTRAT: 'STAGE' }).success).toBe(false);
  });

  it('exige un champ obligatoire et tolère l’absence des autres', () => {
    const schema = schemaValeursChamps([
      champ({ code: 'OBLIGATOIRE', obligatoire: true }),
      champ({ code: 'FACULTATIF' }),
    ]);

    expect(schema.safeParse({ OBLIGATOIRE: 'oui' }).success).toBe(true);
    expect(schema.safeParse({ FACULTATIF: 'oui' }).success).toBe(false);
  });

  it('impose la forme de chaque type', () => {
    const schema = schemaValeursChamps([
      champ({ code: 'NOMBRE', type: 'NUMBER' }),
      champ({ code: 'DRAPEAU', type: 'BOOLEAN' }),
      champ({ code: 'JOUR', type: 'DATE' }),
    ]);

    expect(schema.safeParse({ NOMBRE: 3, DRAPEAU: true, JOUR: '2026-01-31' }).success).toBe(true);
    expect(schema.safeParse({ NOMBRE: 'trois' }).success).toBe(false);
    expect(schema.safeParse({ JOUR: '31/01/2026' }).success).toBe(false);
  });

  it('refuse une clé inconnue plutôt que de l’ignorer en silence', () => {
    const schema = schemaValeursChamps([champ({ code: 'CONNU' })]);

    expect(schema.safeParse({ INCONNU: 'valeur' }).success).toBe(false);
  });

  it('n’accepte plus la saisie d’un champ archivé', () => {
    const schema = schemaValeursChamps([champ({ code: 'RETIRE', statut: 'ARCHIVED' })]);

    expect(schema.safeParse({ RETIRE: 'valeur' }).success).toBe(false);
  });
});

describe('déclaration d’un champ personnalisé', () => {
  const valide = {
    code: 'taille_tshirt',
    libelle: 'Taille de t-shirt',
    type: 'TEXT' as const,
  };

  it('normalise le code en majuscules, comme la structure', () => {
    expect(creerChampPersonnaliseSchema.parse(valide).code).toBe('TAILLE_TSHIRT');
  });

  it('exige des valeurs pour un champ de type liste', () => {
    const resultat = creerChampPersonnaliseSchema.safeParse({ ...valide, type: 'LIST' });

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(REFUS_CHAMPS.VALEURS_LISTE_REQUISES);
  });

  it('refuse des valeurs sur un champ qui n’est pas une liste', () => {
    const resultat = creerChampPersonnaliseSchema.safeParse({
      ...valide,
      valeursPossibles: ['a', 'b'],
    });

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(REFUS_CHAMPS.VALEURS_LISTE_INTERDITES);
  });

  it('refuse d’ouvrir à l’employé un champ qu’il n’a pas le droit de relire', () => {
    const resultat = creerChampPersonnaliseSchema.safeParse({
      ...valide,
      sensible: true,
      modifiableParEmploye: true,
    });

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(REFUS_CHAMPS.SENSIBLE_NON_MODIFIABLE);
  });

  it('ne laisse modifier ni le code ni le type après coup', () => {
    const resultat = modifierChampPersonnaliseSchema.parse({
      libelle: 'Autre libellé',
      code: 'AUTRE',
      type: 'NUMBER',
    }) as Record<string, unknown>;

    expect(resultat['code']).toBeUndefined();
    expect(resultat['type']).toBeUndefined();
  });
});

describe('champ sensible (CA-5)', () => {
  const champs = [champ({ code: 'PUBLIC' }), champ({ code: 'SECRET', sensible: true })];

  it('retire le champ de la liste pour qui n’a pas le droit de le lire', () => {
    expect(champsLisibles(champs, false).map((ligne) => ligne.code)).toEqual(['PUBLIC']);
    expect(champsLisibles(champs, true)).toHaveLength(2);
  });

  it('retire la valeur plutôt que de la masquer', () => {
    // Masquer dirait déjà que le champ existe et qu'il est rempli — ce que le
    // critère d'acceptation refuse explicitement.
    const lues = valeursLisibles({ PUBLIC: 'M', SECRET: 'confidentiel' }, champs, false);

    expect(lues).toEqual({ PUBLIC: 'M' });
    expect(Object.keys(lues)).not.toContain('SECRET');
  });

  it('rend tout à qui détient la permission', () => {
    expect(valeursLisibles({ PUBLIC: 'M', SECRET: 'x' }, champs, true)).toEqual({
      PUBLIC: 'M',
      SECRET: 'x',
    });
  });
});
