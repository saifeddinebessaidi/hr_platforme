import { describe, expect, it } from 'vitest';
import {
  ELEMENTS_PAR_ACTION,
  composerActionsDuJour,
  echeanceDemandeConge,
  plusPressante,
  regrouperParResponsable,
  severiteDEcheance,
  severiteChangementDossier,
  severiteDemandeConge,
  severiteEvaluateur,
  type ActionPilotage,
  type ElementAction,
  type Responsable,
} from './actions';

const AUJOURDHUI = '2026-12-09';

function element(id: string, severite: ElementAction['severite'], echeance: string | null) {
  return { id, libelle: id, sujet: null, periode: null, echeance, severite, lien: null };
}

describe('gravité d’une demande de congé — lue sur les rappels de HRP-066', () => {
  it('est en retard le jour où la relance part (48 h atteintes)', () => {
    expect(
      severiteDemandeConge({ soumiseLe: '2026-12-07', debut: '2027-01-10' }, AUJOURDHUI),
    ).toEqual({ severite: 'EN_RETARD', echeance: '2026-12-09' });
  });

  it('est à traiter aujourd’hui quand l’absence commence dans moins de deux jours', () => {
    expect(
      severiteDemandeConge(
        { soumiseLe: '2026-12-09T08:00:00.000Z', debut: '2026-12-10' },
        AUJOURDHUI,
      ),
    ).toEqual({ severite: 'AUJOURDHUI', echeance: '2026-12-10' });
  });

  it('est « bientôt » tant que rien n’est dû, avec la date de la relance pour échéance', () => {
    expect(
      severiteDemandeConge({ soumiseLe: '2026-12-08', debut: '2027-02-01' }, AUJOURDHUI),
    ).toEqual({ severite: 'BIENTOT', echeance: '2026-12-10' });
  });

  it('prend le premier jour de l’absence comme échéance s’il vient avant la relance', () => {
    expect(echeanceDemandeConge({ soumiseLe: '2026-12-09', debut: '2026-12-10' })).toBe(
      '2026-12-10',
    );
  });
});

describe('gravité d’une modification de dossier en attente', () => {
  it('est à traiter aujourd’hui, puis en retard au délai de traitement atteint', () => {
    expect(severiteChangementDossier('2026-12-08T10:00:00.000Z', AUJOURDHUI)).toEqual({
      severite: 'AUJOURDHUI',
      echeance: '2026-12-10',
    });
    expect(severiteChangementDossier('2026-12-07T10:00:00.000Z', AUJOURDHUI)).toEqual({
      severite: 'EN_RETARD',
      echeance: '2026-12-09',
    });
  });
});

describe('gravité d’une échéance', () => {
  it('passée → en retard, ce jour → aujourd’hui, dans l’horizon → bientôt, au-delà → rien', () => {
    expect(severiteDEcheance('2026-12-08', AUJOURDHUI)).toBe('EN_RETARD');
    expect(severiteDEcheance('2026-12-09', AUJOURDHUI)).toBe('AUJOURDHUI');
    expect(severiteDEcheance('2026-12-16', AUJOURDHUI)).toBe('BIENTOT');
    expect(severiteDEcheance('2026-12-17', AUJOURDHUI)).toBeNull();
  });

  it('accepte un horizon plus long (documents)', () => {
    expect(severiteDEcheance('2027-01-08', AUJOURDHUI, 30)).toBe('BIENTOT');
  });
});

describe('gravité d’un évaluateur — lue sur le suivi de HRP-092', () => {
  it('rien à rendre n’est rien à faire, même après l’échéance', () => {
    expect(severiteEvaluateur({ aRendre: 0, enRetard: 0 }, -3)).toBeNull();
  });

  it('un retard compté par le suivi l’emporte', () => {
    expect(severiteEvaluateur({ aRendre: 2, enRetard: 2 }, -1)).toBe('EN_RETARD');
  });

  it('le jour de clôture est « aujourd’hui », la semaine qui vient « bientôt »', () => {
    expect(severiteEvaluateur({ aRendre: 2, enRetard: 0 }, 0)).toBe('AUJOURDHUI');
    expect(severiteEvaluateur({ aRendre: 2, enRetard: 0 }, 7)).toBe('BIENTOT');
    expect(severiteEvaluateur({ aRendre: 2, enRetard: 0 }, 8)).toBeNull();
  });
});

describe('regroupement par responsable', () => {
  const paul: Responsable = { type: 'PERSONNE', id: 'u-paul', nom: 'Paul Martin' };

  it('fait une action par responsable, à la gravité de son élément le plus pressant', () => {
    const actions = regrouperParResponsable(
      'CONGES',
      [
        { responsable: paul, element: element('d-1', 'BIENTOT', '2026-12-11') },
        { responsable: paul, element: element('d-2', 'EN_RETARD', '2026-12-05') },
        { responsable: { type: 'RH' }, element: element('d-3', 'AUJOURDHUI', '2026-12-09') },
      ],
      () => '/conges/equipe',
    );

    expect(actions.map((a) => [a.cle, a.severite, a.nombre, a.echeance])).toEqual([
      ['CONGES:P:u-paul', 'EN_RETARD', 2, '2026-12-05'],
      ['CONGES:RH', 'AUJOURDHUI', 1, '2026-12-09'],
    ]);
    expect(actions[0]?.elements.map((e) => e.id)).toEqual(['d-2', 'd-1']);
  });

  it('tronque les éléments nommés mais garde le total', () => {
    const lignes = Array.from({ length: ELEMENTS_PAR_ACTION + 5 }, (_, i) => ({
      responsable: paul,
      element: element(`d-${String(i).padStart(2, '0')}`, 'BIENTOT', '2026-12-12'),
    }));
    const [action] = regrouperParResponsable('CONGES', lignes, () => null);

    expect(action?.nombre).toBe(ELEMENTS_PAR_ACTION + 5);
    expect(action?.elements).toHaveLength(ELEMENTS_PAR_ACTION);
  });

  it('dit la plus pressante de plusieurs gravités', () => {
    expect(plusPressante(['BIENTOT', 'AUJOURDHUI'])).toBe('AUJOURDHUI');
    expect(plusPressante([])).toBe('BIENTOT');
  });
});

describe('« tout est vert »', () => {
  const action = (severite: ActionPilotage['severite']): ActionPilotage => ({
    cle: severite,
    source: 'DOCUMENTS',
    severite,
    responsable: { type: 'RH' },
    nombre: 1,
    echeance: null,
    contexte: null,
    lien: null,
    elements: [],
    relance: null,
    relanceeAujourdhui: false,
  });

  it('est vert quand seul « bientôt » reste', () => {
    const jour = composerActionsDuJour(AUJOURDHUI, [
      { source: 'DOCUMENTS', actions: { etat: 'ok', valeur: [action('BIENTOT')] } },
    ]);
    expect(jour.aJour).toBe(true);
    expect(jour.compte).toEqual({ EN_RETARD: 0, AUJOURDHUI: 0, BIENTOT: 1 });
  });

  it('n’est pas vert dès qu’une action est due aujourd’hui', () => {
    const jour = composerActionsDuJour(AUJOURDHUI, [
      { source: 'CONGES', actions: { etat: 'ok', valeur: [action('AUJOURDHUI')] } },
    ]);
    expect(jour.aJour).toBe(false);
  });

  it('n’est jamais vert devant une section en échec — on ne sait pas', () => {
    const jour = composerActionsDuJour(AUJOURDHUI, [
      { source: 'CONGES', actions: { etat: 'erreur' } },
    ]);
    expect(jour.aJour).toBe(false);
  });
});
