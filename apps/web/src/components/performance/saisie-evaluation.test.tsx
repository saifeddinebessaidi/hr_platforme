import type { FicheEvaluation } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { SaisieEvaluation } from './saisie-evaluation';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-REV-001` (HRP-082).
 *
 * Quatre choses s'y vérifient, et ce sont celles sur lesquelles le ticket
 * engage : le score **en direct** (`CA-1`), le récapitulatif avant
 * soumission (`CA-4`), la lecture seule après soumission (`CA-5`), et le
 * conflit qui **ne perd rien** (`CA-8`).
 */

const { apiFetch, ApiError } = vi.hoisted(() => {
  class ApiErreurFeinte extends Error {
    constructor(
      readonly code: string,
      readonly details?: { rule?: string; params?: Record<string, unknown> }[],
    ) {
      super(code);
    }
  }
  return { apiFetch: vi.fn(), ApiError: ApiErreurFeinte };
});

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch, ApiError };
});

const CRITERES = [
  {
    id: 'c-1',
    libelle: 'Qualité',
    consigne: 'Soin apporté au travail rendu.',
    ponderation: 6_000,
    ordre: 0,
    obligatoire: true,
    exclusionAutorisee: false,
    note: null,
    commentaire: null,
    nonApplicable: false,
    justification: null,
  },
  {
    id: 'c-2',
    libelle: 'Autonomie',
    consigne: null,
    ponderation: 4_000,
    ordre: 1,
    obligatoire: true,
    // `HRP-084` — le seul critère que la grille autorise à écarter.
    exclusionAutorisee: true,
    note: null,
    commentaire: null,
    nonApplicable: false,
    justification: null,
  },
];

const FICHE: FicheEvaluation = {
  id: 'e-1',
  statut: 'A_FAIRE',
  version: 3,
  employe: { id: 'emp-1', nom: 'Awa Diallo', poste: 'Ingénieure', departement: 'Produit' },
  campagne: {
    id: 'c-1',
    nom: 'Entretiens 2027',
    statut: 'LANCEE',
    clotureLe: '2028-01-31',
    periodeDebut: '2027-01-01',
    periodeFin: '2027-12-31',
  },
  echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
  criteres: CRITERES,
  pointsForts: null,
  axesAmelioration: null,
  soumiseLe: null,
  enRetard: false,
  saisie: { modifiable: true, motif: null },
  brouillonDe: null,
  evaluateur: { id: 'mgr-1', nom: 'Moussa Bâ' },
  notes: [],
  peutAnnoter: false,
  commentairesEvalue: [],
  score: {
    evaluationId: 'e-1',
    scoreCentiemes: null,
    pourcentageDixiemes: null,
    echelleMaximum: 5,
    sommeMillioniemes: 0,
    provisoire: true,
    ponderationNoteeCentiemes: 0,
    baseCentiemes: 10_000,
    redistribue: false,
    criteresExclus: [],
    criteresManquants: [],
    contributions: [],
    modele: { id: 'm-1', nom: 'Grille 2027', version: 1 },
    calculeLe: null,
  },
};

function router(fiche: FicheEvaluation, ecriture?: () => unknown): void {
  apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
    if (options?.method !== undefined) {
      const resultat = ecriture?.();
      if (resultat instanceof Error) return Promise.reject(resultat);
      return Promise.resolve(resultat ?? { ...fiche, version: fiche.version + 1 });
    }
    // `HRP-126` — les objectifs de la période, montés en lecture seule sous
    // la grille : une liste, et non la fiche.
    if (chemin.endsWith('/objectifs')) return Promise.resolve([]);
    if (chemin.startsWith('/performance/evaluations/')) return Promise.resolve(fiche);
    return Promise.resolve({});
  });
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('CA-1 — le score en direct', () => {
  it('se met à jour dès qu’une note est posée, sans aller-retour au serveur', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    expect(await screen.findByText('Aucune note saisie')).toBeInTheDocument();

    // Quatre sur le critère à 60 % : 4 × 0,60 = 2,40 ; l'autre n'est pas noté.
    await utilisateur.click(screen.getAllByRole('radio')[3] as HTMLElement);

    // Le calcul est celui du serveur (`calculerScore`, `HRP-083`), pas une
    // seconde implémentation : c'est ce qui empêche l'indicateur et le refus
    // de se contredire (`HRP-076`).
    expect(await screen.findByText('2.40 sur 5 (48.0 %)')).toBeInTheDocument();
  });

  it('dit qu’un score incomplet n’est pas comparable', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    await utilisateur.click((await screen.findAllByRole('radio'))[3] as HTMLElement);

    expect(screen.getByText(/Score provisoire/)).toBeInTheDocument();
  });
});

describe('CA-4 — le récapitulatif', () => {
  it('ne soumet pas au premier clic', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    await utilisateur.click(await screen.findByRole('button', { name: 'Soumettre' }));

    // La soumission rend l'évaluation visible des RH et ferme la saisie :
    // un bouton qui ferait cela d'un clic serait cliqué par erreur.
    expect(screen.getByText('Avant de soumettre')).toBeInTheDocument();
    expect(screen.getByText(/visible des RH/)).toBeInTheDocument();
    expect(apiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('soumettre'),
      expect.anything(),
    );
  });

  it('soumet après confirmation', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    await utilisateur.click(await screen.findByRole('button', { name: 'Soumettre' }));
    await utilisateur.click(screen.getByRole('button', { name: 'Confirmer la soumission' }));

    expect(apiFetch).toHaveBeenCalledWith(
      '/performance/evaluations/e-1/soumettre',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

describe('CA-5, CA-6 — la saisie fermée', () => {
  it('passe en lecture seule une fois soumise, et dit le geste qui rouvre', async () => {
    router({ ...FICHE, statut: 'SOUMISE', saisie: { modifiable: false, motif: 'SOUMISE' } });
    render(<SaisieEvaluation evaluationId="e-1" />);

    expect(await screen.findByText(/réouverture demandée aux RH/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Soumettre' })).not.toBeInTheDocument();
    for (const bouton of screen.getAllByRole('radio')) {
      expect(bouton).toBeDisabled();
    }
  });

  it('distingue la campagne close, qui appelle une prolongation', async () => {
    // Trois motifs et non un booléen : « réouverture » et « prolongation »
    // ne se demandent pas pour la même chose (`HRP-070`, même règle).
    router({ ...FICHE, saisie: { modifiable: false, motif: 'CAMPAGNE_CLOSE' } });
    render(<SaisieEvaluation evaluationId="e-1" />);

    expect(await screen.findByText(/prolongation se demande aux RH/)).toBeInTheDocument();
  });
});

describe('CA-8 — le conflit', () => {
  it('annonce le conflit et garde la saisie à l’écran', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE, () => new ApiError('CONFLICT', [{ rule: 'evaluation-conflit' }]));
    render(<SaisieEvaluation evaluationId="e-1" />);

    await utilisateur.click((await screen.findAllByRole('radio'))[3] as HTMLElement);
    await utilisateur.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/enregistrée ailleurs/);
    // **Rien n'est perdu** : la note saisie est toujours cochée, et c'est son
    // auteur qui décide quoi en faire.
    expect(screen.getAllByRole('radio')[3]).toBeChecked();
  });
});

describe('CA-3 — les critères manquants', () => {
  it('nomme les critères que le serveur a refusés', async () => {
    const utilisateur = userEvent.setup();
    router(
      FICHE,
      () =>
        new ApiError('VALIDATION_FAILED', [
          {
            rule: 'evaluation-critere-manquant',
            params: { criteres: 'Qualité, Autonomie', nombre: 2 },
          },
        ]),
    );
    render(<SaisieEvaluation evaluationId="e-1" />);

    await utilisateur.click(await screen.findByRole('button', { name: 'Soumettre' }));
    await utilisateur.click(screen.getByRole('button', { name: 'Confirmer la soumission' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /2 critères obligatoires ne sont pas notés : Qualité, Autonomie/,
    );
  });
});

describe('accessibilité — invariants du filet de HRP-074', () => {
  it('ne porte aucune violation', async () => {
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);
    await screen.findByText('Awa Diallo');

    attendreAucuneViolation(document.body, 'PERF-REV-001');
  });
});

describe('HRP-084 — le critère sans objet', () => {
  it('n’offre la case que sur les critères que la grille autorise — CA-3', async () => {
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    // Proposer la case puis refuser l'écriture serait pire que de ne pas la
    // proposer : « Qualité » ne l'a pas, « Autonomie » si.
    expect(await screen.findAllByRole('checkbox')).toHaveLength(1);
  });

  it('demande la justification dès que le critère est écarté — CA-2', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    await utilisateur.click(await screen.findByRole('checkbox'));

    expect(screen.getByLabelText('Justification (obligatoire)')).toBeInTheDocument();
  });

  it('retire la note et redistribue le score en direct — CA-1', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    // Quatre sur « Qualité » (60 %) : 2,40 sur la grille entière.
    await utilisateur.click((await screen.findAllByRole('radio'))[3] as HTMLElement);
    expect(screen.getByText('2.40 sur 5 (48.0 %)')).toBeInTheDocument();

    // « Autonomie » (40 %) écartée : la base tombe à 60 %, et les 60 % de
    // « Qualité » redeviennent 100 % — le score passe à 4,00.
    await utilisateur.click(screen.getByRole('checkbox'));

    expect(screen.getByText('4.00 sur 5 (80.0 %)')).toBeInTheDocument();
    expect(screen.getByText(/Base de calcul : 60 %/)).toBeInTheDocument();
  });

  it('ferme la note d’un critère écarté', async () => {
    const utilisateur = userEvent.setup();
    router(FICHE);
    render(<SaisieEvaluation evaluationId="e-1" />);

    await utilisateur.click(await screen.findByRole('checkbox'));

    // Une note sans effet sur le score se lirait comme une appréciation.
    const boutons = screen.getAllByRole('radio');
    expect(boutons[boutons.length - 1]).toBeDisabled();
  });
});

describe('HRP-088 — le changement de manager', () => {
  it('nomme l’auteur du brouillon repris — CA-3', async () => {
    // Reprendre un brouillon sans savoir de qui il est, c'est découvrir sous
    // sa signature des phrases qu'on n'a pas écrites. Le nom vient du
    // serveur (`lastEditorId`, inscrit à chaque enregistrement) et non d'une
    // déduction faite au moment de la réaffectation, qui aurait menti dès la
    // deuxième mutation.
    router({ ...FICHE, statut: 'BROUILLON', brouillonDe: { id: 'emp-9', nom: 'Moussa Bâ' } });
    render(<SaisieEvaluation evaluationId="e-1" />);

    expect(await screen.findByText(/Brouillon rédigé par Moussa Bâ/)).toBeInTheDocument();
    // La saisie reste ouverte : le successeur complète ou corrige.
    expect(screen.getByRole('button', { name: 'Soumettre' })).toBeInTheDocument();
  });

  it('n’annonce rien quand le brouillon est le sien', async () => {
    router({ ...FICHE, statut: 'BROUILLON' });
    render(<SaisieEvaluation evaluationId="e-1" />);

    await screen.findByText('Awa Diallo');
    expect(screen.queryByText(/Brouillon rédigé par/)).not.toBeInTheDocument();
  });

  it('affiche les notes complémentaires signées et datées, à part — CA-6', async () => {
    router({
      ...FICHE,
      statut: 'SOUMISE',
      saisie: { modifiable: false, motif: 'SOUMISE' },
      notes: [
        {
          id: 'n-1',
          contenu: 'Six mois sous ma responsabilité : la montée en charge a été nette.',
          auteur: { id: 'emp-7', nom: 'Fatou Sow' },
          ajouteeLe: '2028-02-01T09:00:00.000Z',
        },
      ],
      peutAnnoter: false,
    });
    render(<SaisieEvaluation evaluationId="e-1" />);

    expect(await screen.findByText('Notes complémentaires')).toBeInTheDocument();
    expect(screen.getByText(/montée en charge a été nette/)).toBeInTheDocument();
    // Signée et datée : une note anonyme se lirait comme un ajout de l'auteur
    // de l'évaluation, qui n'a justement pas écrit celle-là.
    expect(screen.getByText(/Fatou Sow/)).toBeInTheDocument();
    // Lecture seule : le successeur ne récrit pas une évaluation rendue.
    expect(
      screen.queryByRole('textbox', { name: 'Votre note complémentaire' }),
    ).not.toBeInTheDocument();
  });

  it('n’offre le formulaire que si le serveur a dit que la note est possible — CA-2', async () => {
    const utilisateur = userEvent.setup();
    router({
      ...FICHE,
      statut: 'SOUMISE',
      saisie: { modifiable: false, motif: 'SOUMISE' },
      peutAnnoter: true,
    });
    render(<SaisieEvaluation evaluationId="e-1" />);

    const zone = await screen.findByRole('textbox', { name: 'Votre note complémentaire' });
    // En deçà du minimum, le bouton reste fermé : une note de trois mots
    // serait refusée par le serveur, et c'est le même seuil qui le dit ici.
    expect(screen.getByRole('button', { name: 'Ajouter la note' })).toBeDisabled();

    await utilisateur.type(zone, 'Six mois sous ma responsabilité, progression nette.');
    await utilisateur.click(screen.getByRole('button', { name: 'Ajouter la note' }));

    expect(apiFetch).toHaveBeenCalledWith(
      '/performance/evaluations/e-1/notes',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('dit qu’une évaluation annulée l’est parce que l’évalué est parti — CA-7', async () => {
    router({ ...FICHE, statut: 'ANNULEE', saisie: { modifiable: false, motif: 'ANNULEE' } });
    render(<SaisieEvaluation evaluationId="e-1" />);

    expect(await screen.findByText(/quitté l’entreprise/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Soumettre' })).not.toBeInTheDocument();
  });
});
