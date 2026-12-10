import { describe, expect, it } from 'vitest';
import {
  ETAPES_ASSISTANT,
  ETAPES_ASSISTANT_IDS,
  etatAssistant,
  progression,
} from './assistant.schema';

/**
 * Progression de l'assistant (HRP-048, CA-2 et CA-4).
 *
 * Fonction pure : « où en est cette entreprise ? » doit se trancher sur un
 * ensemble de faits, sans base — c'est elle qui décide si la carte de reprise
 * reste affichée.
 */

const etat = (
  faites: string[] = [],
  declarees: string[] = [],
  passees: string[] = [],
): ReturnType<typeof etatAssistant> =>
  etatAssistant({
    faites: new Set(faites),
    declarees: new Set(declarees),
    passees: new Set(passees),
  });

describe('reprise et progression', () => {
  it('ouvre sur la première étape quand rien n’est fait', () => {
    const resultat = etat();

    expect(resultat.reprendreA).toBe('profil');
    expect(resultat.terminees).toBe(0);
    expect(resultat.acheve).toBe(false);
  });

  it('reprend à la première étape **incomplète** (CA-2)', () => {
    expect(etat(['structure'], ['profil']).reprendreA).toBe('import');
  });

  it('ne repasse pas indéfiniment devant une étape reportée', () => {
    // Repasser sur ce qu'on a choisi de remettre à plus tard serait du
    // harcèlement : on reprend à la suivante.
    expect(etat([], ['profil'], ['structure']).reprendreA).toBe('import');
  });

  it('ne compte que les étapes livrées', () => {
    // Une étape sans écran, comptée, afficherait une progression qui ne
    // peut pas atteindre 100 %.
    const livrees = ETAPES_ASSISTANT.filter((etape) => etape.livre).length;
    expect(etat().total).toBe(livrees);
  });

  it('considère l’assistant achevé quand tout est fait ou passé', () => {
    const resultat = etat(['structure', 'import', 'conges', 'evaluation'], ['profil']);

    expect(resultat.acheve).toBe(true);
    expect(resultat.reprendreA).toBeNull();
  });

  it('l’achève aussi quand le reste a été passé', () => {
    expect(etat([], ['profil'], ['structure', 'import', 'conges', 'evaluation']).acheve).toBe(true);
  });
});

describe('une étape déduite l’emporte sur ce qui a été déclaré', () => {
  it('reste « à faire » si son effet n’existe pas, même déclarée', () => {
    // Un drapeau posé à la main mentirait dès qu'on supprime ce qu'on venait
    // de créer.
    expect(etat([], ['structure']).etapes[1]?.statut).toBe('A_FAIRE');
  });

  it('devient terminée dès que son effet existe, même si elle avait été passée', () => {
    // L'avoir reportée puis faite autrement ne doit pas laisser une tâche
    // ouverte.
    expect(etat(['structure'], [], ['structure']).etapes[1]?.statut).toBe('TERMINEE');
  });

  it('n’est jamais terminée par déclaration seule', () => {
    const deduites = ETAPES_ASSISTANT.filter((etape) => etape.deduite).map((etape) => etape.id);
    const resultat = etat([], deduites);

    for (const etape of resultat.etapes.filter((ligne) => deduites.includes(ligne.etape))) {
      expect(etape.statut, etape.etape).not.toBe('TERMINEE');
    }
  });
});

describe('barre de progression', () => {
  it('va de zéro à cent', () => {
    expect(progression(etat())).toBe(0);
    expect(progression(etat(['structure', 'import', 'conges', 'evaluation'], ['profil']))).toBe(
      100,
    );
  });

  it('arrondit sans dépasser', () => {
    expect(progression(etat([], ['profil']))).toBe(20);
  });
});

describe('registre des étapes', () => {
  it('décrit chaque étape déclarée, sans doublon', () => {
    expect(ETAPES_ASSISTANT.map((etape) => etape.id)).toEqual([...ETAPES_ASSISTANT_IDS]);
  });

  it('nomme le ticket de chaque étape encore à livrer', () => {
    // Sans cela, une étape resterait à `false` sans que personne sache qui
    // devait la livrer.
    for (const etape of ETAPES_ASSISTANT) {
      expect(etape.ticket, etape.id).toMatch(/^HRP-\d{3}$/);
    }
  });
});
