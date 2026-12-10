import { describe, expect, it } from 'vitest';
import {
  CORRESPONDANCES_FILTRES,
  CLES_FILTRES_ORGANIGRAMME,
  PARAM_FILTRES_PERDUS,
  cheminVersVue,
  lireFiltres,
  lireFiltresPerdus,
  parametresPourVue,
  vueOpposee,
  type FiltresOrganigramme,
} from './organigramme-vues';

const DEPARTEMENT = '11111111-1111-4111-8111-111111111111';
const SITE = '22222222-2222-4222-8222-222222222222';
const MANAGER = '33333333-3333-4333-8333-333333333333';

function filtres(partiel: Partial<FiltresOrganigramme> = {}): FiltresOrganigramme {
  return {
    recherche: '',
    departementId: '',
    siteId: '',
    managerId: '',
    poste: '',
    statut: '',
    ...partiel,
  };
}

describe('table de correspondance', () => {
  it('couvre chaque clé de filtre exactement une fois', () => {
    const cles = CORRESPONDANCES_FILTRES.map((correspondance) => correspondance.cle);

    expect([...cles].sort()).toEqual([...CLES_FILTRES_ORGANIGRAMME].sort());
    expect(new Set(cles).size).toBe(cles.length);
  });

  it('nomme tous les filtres du tableau : la vue de référence ne perd rien', () => {
    for (const correspondance of CORRESPONDANCES_FILTRES) {
      expect(correspondance.tableau).not.toBeNull();
    }
  });
});

describe('tableau → arbre', () => {
  it('CA-1 — département et statut sont transposés à l’identique', () => {
    const { parametres, perdus } = parametresPourVue(
      filtres({ departementId: DEPARTEMENT, statut: 'NOTICE' }),
      'arbre',
    );

    expect(parametres.get('departementId')).toBe(DEPARTEMENT);
    expect(parametres.get('statut')).toBe('NOTICE');
    expect(perdus).toEqual([]);
  });

  it('CA-2 — le filtre manager devient la racine de l’arbre', () => {
    const { parametres } = parametresPourVue(filtres({ managerId: MANAGER }), 'arbre');

    expect(parametres.get('racine')).toBe(MANAGER);
    expect(parametres.get('managerId')).toBeNull();
  });

  it('CA-3 — la recherche est conservée', () => {
    const { parametres } = parametresPourVue(filtres({ recherche: 'trabelsi' }), 'arbre');

    expect(parametres.get('recherche')).toBe('trabelsi');
  });

  it('CA-4 — site et poste sont signalés, pas inscrits en silence', () => {
    const { parametres, perdus } = parametresPourVue(
      filtres({ siteId: SITE, poste: 'Ingénieur', departementId: DEPARTEMENT }),
      'arbre',
    );

    expect(perdus).toEqual(['siteId', 'poste']);
    expect(parametres.get('siteId')).toBeNull();
    expect(parametres.get('poste')).toBeNull();
    expect(parametres.get(PARAM_FILTRES_PERDUS)).toBe('siteId,poste');
    // Ce qui passe, passe : un filtre perdu n'emporte pas les autres.
    expect(parametres.get('departementId')).toBe(DEPARTEMENT);
  });

  it('ne signale rien quand rien n’est perdu', () => {
    const { parametres } = parametresPourVue(filtres({ statut: 'ACTIVE' }), 'arbre');

    expect(parametres.get(PARAM_FILTRES_PERDUS)).toBeNull();
  });
});

describe('arbre → tableau', () => {
  it('la racine redevient un filtre manager', () => {
    const lus = lireFiltres(new URLSearchParams({ racine: MANAGER }), 'arbre');

    expect(lus.managerId).toBe(MANAGER);
    expect(parametresPourVue(lus, 'tableau').parametres.get('managerId')).toBe(MANAGER);
  });

  it('ne perd jamais rien : le tableau sait tout appliquer', () => {
    const { perdus } = parametresPourVue(
      filtres({
        recherche: 'z',
        departementId: DEPARTEMENT,
        siteId: SITE,
        managerId: MANAGER,
        poste: 'RH',
        statut: 'ACTIVE',
      }),
      'tableau',
    );

    expect(perdus).toEqual([]);
  });

  it('ignore le dépliage et le zoom : ce ne sont pas des filtres', () => {
    const lus = lireFiltres(
      new URLSearchParams({ zoom: '120', ouverts: `${MANAGER}`, cible: MANAGER }),
      'arbre',
    );

    expect(lus).toEqual(filtres());
  });
});

describe('aller-retour', () => {
  it('rend les filtres transposables inchangés dans les deux sens', () => {
    const depart = filtres({
      recherche: 'ben',
      departementId: DEPARTEMENT,
      managerId: MANAGER,
      statut: 'ACTIVE',
    });

    const versArbre = parametresPourVue(depart, 'arbre').parametres;
    const relus = lireFiltres(versArbre, 'arbre');
    const retour = lireFiltres(parametresPourVue(relus, 'tableau').parametres, 'tableau');

    expect(retour).toEqual(depart);
  });
});

describe('cheminVersVue', () => {
  it('construit l’adresse de l’autre vue', () => {
    const { href, perdus } = cheminVersVue(
      new URLSearchParams({ departementId: DEPARTEMENT, siteId: SITE, page: '3', tri: 'poste' }),
      'tableau',
      'arbre',
    );

    expect(href).toContain('/organigramme/arbre?');
    expect(href).toContain(`departementId=${DEPARTEMENT}`);
    // Tri et pagination ne traversent pas : ils décrivent un regard.
    expect(href).not.toContain('page=');
    expect(href).not.toContain('tri=');
    expect(perdus).toEqual(['siteId']);
  });

  it('n’ajoute pas de « ? » quand aucun filtre n’est posé', () => {
    expect(cheminVersVue(new URLSearchParams(), 'arbre', 'tableau').href).toBe('/organigramme');
  });

  it('alterne entre les deux vues', () => {
    expect(vueOpposee('tableau')).toBe('arbre');
    expect(vueOpposee('arbre')).toBe('tableau');
  });
});

describe('lireFiltresPerdus', () => {
  it('rend les clés signalées et écarte ce qui n’en est pas une', () => {
    expect(lireFiltresPerdus(new URLSearchParams({ perdus: 'siteId,inconnu,poste' }))).toEqual([
      'siteId',
      'poste',
    ]);
  });

  it('rend une liste vide en l’absence de signalement', () => {
    expect(lireFiltresPerdus(new URLSearchParams())).toEqual([]);
  });
});
