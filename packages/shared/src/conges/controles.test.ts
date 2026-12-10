import { describe, expect, it } from 'vitest';
import {
  REFUS_CONTROLE,
  controler,
  decalerDeJours,
  preavisRespecte,
  premierRefus,
  seChevauchent,
  type EntreeControles,
} from './controles';

const AUJOURDHUI = '2026-06-01';

function entree(partiel: Partial<EntreeControles> = {}): EntreeControles {
  return {
    periode: { debut: '2026-07-01', fin: '2026-07-03' },
    aujourdhui: AUJOURDHUI,
    statutEmploye: 'ACTIVE',
    politique: {
      preavisJours: 0,
      derogationPreavisAutorisee: false,
      regularisationAutorisee: false,
      justificatifRequis: false,
    },
    demandesExistantes: [],
    justificatifJoint: false,
    ...partiel,
  };
}

const codes = (resultat: ReturnType<typeof controler>): string[] =>
  resultat.map((refus) => refus.code);

describe('seChevauchent — RG-CON-01', () => {
  const juin = { debut: '2026-06-10', fin: '2026-06-20' };

  it('reconnaît un recouvrement complet', () => {
    expect(seChevauchent(juin, { debut: '2026-06-12', fin: '2026-06-15' })).toBe(true);
  });

  it('reconnaît un recouvrement partiel des deux côtés', () => {
    expect(seChevauchent(juin, { debut: '2026-06-01', fin: '2026-06-10' })).toBe(true);
    expect(seChevauchent(juin, { debut: '2026-06-20', fin: '2026-06-30' })).toBe(true);
  });

  it('reconnaît un chevauchement d’un seul jour — le cas limite de CA-2', () => {
    // Un jour compté deux fois est un jour de trop, au bord comme au milieu.
    expect(seChevauchent(juin, { debut: '2026-06-20', fin: '2026-06-20' })).toBe(true);
    expect(seChevauchent(juin, { debut: '2026-06-10', fin: '2026-06-10' })).toBe(true);
  });

  it('laisse passer deux périodes qui se suivent sans se toucher', () => {
    expect(seChevauchent(juin, { debut: '2026-06-21', fin: '2026-06-25' })).toBe(false);
    expect(seChevauchent(juin, { debut: '2026-06-01', fin: '2026-06-09' })).toBe(false);
  });

  it('est symétrique', () => {
    const autre = { debut: '2026-06-15', fin: '2026-06-25' };
    expect(seChevauchent(juin, autre)).toBe(seChevauchent(autre, juin));
  });
});

describe('preavisRespecte — CA-3', () => {
  it('ne demande rien quand le préavis est nul', () => {
    expect(preavisRespecte('2026-06-01', '2026-06-01', 0)).toBe(true);
  });

  it('accepte exactement le jour seuil, bornes comprises', () => {
    // Quinze jours de préavis le 1er : la demande vaut pour le 16, pas le 15.
    expect(preavisRespecte('2026-06-16', '2026-06-01', 15)).toBe(true);
    expect(preavisRespecte('2026-06-15', '2026-06-01', 15)).toBe(false);
  });

  it('franchit un changement de mois et une année bissextile', () => {
    expect(preavisRespecte('2026-07-01', '2026-06-20', 11)).toBe(true);
    expect(preavisRespecte('2028-03-01', '2028-02-15', 15)).toBe(true);
  });
});

describe('decalerDeJours', () => {
  it('reste en dates civiles, sans fuseau', () => {
    expect(decalerDeJours('2026-03-28', 2)).toBe('2026-03-30');
    expect(decalerDeJours('2026-12-31', 1)).toBe('2027-01-01');
    expect(decalerDeJours('2026-01-01', -1)).toBe('2025-12-31');
  });
});

describe('controler — CA-7 : statut de l’employé', () => {
  it('refuse un dossier en pré-intégration', () => {
    expect(codes(controler(entree({ statutEmploye: 'PRE_ONBOARDING' })))).toEqual([
      REFUS_CONTROLE.EMPLOYE_INELIGIBLE,
    ]);
  });

  it('refuse un dossier parti', () => {
    expect(codes(controler(entree({ statutEmploye: 'LEFT' })))).toEqual([
      REFUS_CONTROLE.EMPLOYE_INELIGIBLE,
    ]);
  });

  it('laisse passer un préavis — il se solde souvent en congés', () => {
    expect(controler(entree({ statutEmploye: 'NOTICE' }))).toEqual([]);
  });

  it('n’égrène pas les autres refus par-dessus', () => {
    // Un dossier qui ne peut pas demander rend les autres questions sans
    // objet : une liste de six refus ne se lit pas.
    const resultat = controler(
      entree({
        statutEmploye: 'LEFT',
        periode: { debut: '2026-01-01', fin: '2026-01-05' },
        politique: {
          preavisJours: 30,
          derogationPreavisAutorisee: false,
          regularisationAutorisee: false,
          justificatifRequis: true,
        },
      }),
    );
    expect(resultat).toHaveLength(1);
  });
});

describe('controler — CA-6 : période passée', () => {
  it('refuse une absence close avant aujourd’hui', () => {
    expect(
      codes(controler(entree({ periode: { debut: '2026-05-01', fin: '2026-05-05' } }))),
    ).toContain(REFUS_CONTROLE.PERIODE_PASSEE);
  });

  it('accepte une absence qui court encore', () => {
    // La **fin** et non le début : une absence en cours se pose encore.
    expect(controler(entree({ periode: { debut: '2026-05-28', fin: '2026-06-03' } }))).toEqual([]);
  });

  it('accepte le passé quand la politique régularise', () => {
    expect(
      controler(
        entree({
          periode: { debut: '2026-05-01', fin: '2026-05-05' },
          politique: {
            preavisJours: 0,
            derogationPreavisAutorisee: false,
            regularisationAutorisee: true,
            justificatifRequis: false,
          },
        }),
      ),
    ).toEqual([]);
  });
});

describe('controler — CA-3 : préavis et dérogation', () => {
  const avecPreavis = (derogationPreavisAutorisee: boolean) => ({
    preavisJours: 15,
    derogationPreavisAutorisee,
    regularisationAutorisee: false,
    justificatifRequis: false,
  });

  it('refuse une demande pour dans cinq jours quand le préavis en exige quinze', () => {
    const resultat = controler(
      entree({
        periode: { debut: '2026-06-06', fin: '2026-06-08' },
        politique: avecPreavis(false),
      }),
    );

    expect(codes(resultat)).toEqual([REFUS_CONTROLE.PREAVIS_NON_RESPECTE]);
    expect(resultat[0]?.params).toMatchObject({
      preavisJours: 15,
      premierJourPossible: '2026-06-16',
      derogationPossible: 0,
    });
  });

  it('lève le préavis sur une dérogation motivée, quand la politique l’autorise', () => {
    expect(
      controler(
        entree({
          periode: { debut: '2026-06-06', fin: '2026-06-08' },
          politique: avecPreavis(true),
          motifDerogation: 'Hospitalisation en urgence',
        }),
      ),
    ).toEqual([]);
  });

  it('refuse la dérogation là où la politique l’interdit, et le dit autrement', () => {
    // Ce n'est pas « vous avez mal compté vos jours », c'est « ce n'est pas
    // la bonne porte ».
    expect(
      codes(
        controler(
          entree({
            periode: { debut: '2026-06-06', fin: '2026-06-08' },
            politique: avecPreavis(false),
            motifDerogation: 'Hospitalisation en urgence',
          }),
        ),
      ),
    ).toEqual([REFUS_CONTROLE.DEROGATION_INTERDITE]);
  });

  it('ne refuse pas une dérogation sans objet', () => {
    // Le préavis est déjà respecté : refuser serait pédant.
    expect(
      controler(
        entree({ politique: avecPreavis(true), motifDerogation: 'Hospitalisation en urgence' }),
      ),
    ).toEqual([]);
  });

  it('ignore un motif de dérogation vide', () => {
    expect(
      codes(
        controler(
          entree({
            periode: { debut: '2026-06-06', fin: '2026-06-08' },
            politique: avecPreavis(true),
            motifDerogation: '   ',
          }),
        ),
      ),
    ).toEqual([REFUS_CONTROLE.PREAVIS_NON_RESPECTE]);
  });
});

describe('controler — CA-2 : chevauchement', () => {
  const existante = { id: 'd-1', debut: '2026-07-02', fin: '2026-07-10', statut: 'EN_ATTENTE' };

  it('nomme la demande en conflit et ses dates', () => {
    const resultat = controler(entree({ demandesExistantes: [existante] }));

    expect(codes(resultat)).toEqual([REFUS_CONTROLE.CHEVAUCHEMENT]);
    expect(resultat[0]?.params).toEqual({
      demandeId: 'd-1',
      debut: '2026-07-02',
      fin: '2026-07-10',
    });
  });

  it('laisse passer une demande qui ne touche pas', () => {
    expect(
      controler(
        entree({
          demandesExistantes: [{ ...existante, debut: '2026-08-01', fin: '2026-08-10' }],
        }),
      ),
    ).toEqual([]);
  });

  it('n’examine que les demandes qu’on lui donne — le filtre est en base', () => {
    // La liste reçue est déjà restreinte aux statuts actifs : refuser ici sur
    // un statut annulé reviendrait à filtrer deux fois, à deux endroits.
    expect(controler(entree({ demandesExistantes: [] }))).toEqual([]);
  });
});

describe('controler — CA-4 : justificatif', () => {
  const exigeant = {
    preavisJours: 0,
    derogationPreavisAutorisee: false,
    regularisationAutorisee: false,
    justificatifRequis: true,
  };

  it('refuse l’absence de pièce quand le type l’exige', () => {
    expect(codes(controler(entree({ politique: exigeant })))).toEqual([
      REFUS_CONTROLE.JUSTIFICATIF_REQUIS,
    ]);
  });

  it('accepte quand la pièce est jointe', () => {
    expect(controler(entree({ politique: exigeant, justificatifJoint: true }))).toEqual([]);
  });
});

describe('controler — l’ordre et le cumul', () => {
  it('rend tous les refus à la fois, pour que l’aperçu corrige en une passe', () => {
    const resultat = controler(
      entree({
        periode: { debut: '2026-05-01', fin: '2026-05-05' },
        politique: {
          preavisJours: 15,
          derogationPreavisAutorisee: false,
          regularisationAutorisee: false,
          justificatifRequis: true,
        },
        demandesExistantes: [
          { id: 'd-1', debut: '2026-05-02', fin: '2026-05-03', statut: 'VALIDEE' },
        ],
      }),
    );

    expect(codes(resultat)).toEqual([
      REFUS_CONTROLE.PERIODE_PASSEE,
      REFUS_CONTROLE.PREAVIS_NON_RESPECTE,
      REFUS_CONTROLE.CHEVAUCHEMENT,
      REFUS_CONTROLE.JUSTIFICATIF_REQUIS,
    ]);
  });

  it('premierRefus rend exactement le premier de la même liste', () => {
    const donnees = entree({
      periode: { debut: '2026-05-01', fin: '2026-05-05' },
      demandesExistantes: [
        { id: 'd-1', debut: '2026-05-02', fin: '2026-05-03', statut: 'VALIDEE' },
      ],
    });

    // Deux parcours de la même règle auraient fini par diverger : il n'y en
    // a qu'un.
    expect(premierRefus(donnees)).toEqual(controler(donnees)[0]);
  });

  it('rend null quand rien ne s’oppose', () => {
    expect(premierRefus(entree())).toBeNull();
  });
});
