import { describe, expect, it } from 'vitest';
import {
  DECISIONS_DEMANDE,
  MOTIF_DECISION_MIN,
  MOTIF_OBLIGATOIRE,
  REFUS_DECISION,
  STATUTS_DECIDABLES,
  STATUT_APRES_DECISION,
  annulerDemandeSchema,
  demiJourneesRestantes,
  motifSuffisant,
  periodeCommencee,
  refuserDemandeSchema,
  regimeAnnulation,
  transitionDecisionAutorisee,
  validerDemandeSchema,
  type DecisionDemande,
} from './decision';
import type { JourDecompte } from './decompte';
import { STATUTS_DEMANDE, type StatutDemande } from './demande.schema';

const MOTIF = 'Effectif insuffisant sur la période';

describe('transitionDecisionAutorisee — CA-4', () => {
  it('n’ouvre valider et refuser que depuis une demande en attente', () => {
    for (const decision of ['VALIDER', 'REFUSER'] as const) {
      expect(transitionDecisionAutorisee('EN_ATTENTE', decision)).toBe(true);
      for (const statut of ['VALIDEE', 'REFUSEE', 'ANNULEE', 'BROUILLON'] as const) {
        expect(transitionDecisionAutorisee(statut, decision)).toBe(false);
      }
    }
  });

  it('ouvre l’annulation depuis les deux statuts vivants — HRP-064', () => {
    // Retirer une demande en attente et défaire une absence accordée sont le
    // même geste vu du solde : une libération.
    expect(transitionDecisionAutorisee('EN_ATTENTE', 'ANNULER')).toBe(true);
    expect(transitionDecisionAutorisee('VALIDEE', 'ANNULER')).toBe(true);
  });

  it('refuse d’annuler ce qui est déjà clos — CA-5', () => {
    for (const statut of ['REFUSEE', 'ANNULEE', 'BROUILLON'] as const) {
      expect(transitionDecisionAutorisee(statut, 'ANNULER')).toBe(false);
    }
  });

  it('refuse de rejouer une décision déjà prise — le cas du second valideur', () => {
    // `CA-4` : deux managers ouvrent la même demande, le second arrive après.
    expect(transitionDecisionAutorisee(STATUT_APRES_DECISION.VALIDER, 'VALIDER')).toBe(false);
    expect(transitionDecisionAutorisee(STATUT_APRES_DECISION.REFUSER, 'REFUSER')).toBe(false);
  });

  it('couvre les trois décisions, et seulement des statuts connus', () => {
    // La table est le contrat : une décision ajoutée sans sa ligne se voit
    // ici plutôt qu'en production, où elle n'autoriserait rien en silence.
    const statuts: readonly string[] = STATUTS_DEMANDE;
    for (const decision of DECISIONS_DEMANDE) {
      expect(STATUTS_DECIDABLES[decision].length).toBeGreaterThan(0);
      for (const statut of STATUTS_DECIDABLES[decision]) expect(statuts).toContain(statut);
    }
  });
});

describe('motifSuffisant — EXI-CON-04, TST-011', () => {
  it('n’exige inconditionnellement un motif qu’au refus', () => {
    // `ANNULER` est à `false` **parce que** son obligation est
    // conditionnelle (`HRP-064`, `CA-6`) : elle dépend de qui annule, et
    // c'est `regimeAnnulation` qui la porte.
    expect(MOTIF_OBLIGATOIRE).toEqual({ VALIDER: false, REFUSER: true, ANNULER: false });
  });

  it('accepte une validation sans motif', () => {
    expect(motifSuffisant('VALIDER', null)).toBe(true);
  });

  it('refuse un refus muet, vide ou bâclé', () => {
    expect(motifSuffisant('REFUSER', null)).toBe(false);
    expect(motifSuffisant('REFUSER', '   ')).toBe(false);
    expect(motifSuffisant('REFUSER', 'non')).toBe(false);
  });

  it('accepte un motif d’au moins dix caractères, espaces de bord retirés', () => {
    expect(motifSuffisant('REFUSER', MOTIF)).toBe(true);
    expect(motifSuffisant('REFUSER', `  ${'x'.repeat(MOTIF_DECISION_MIN)}  `)).toBe(true);
    expect(motifSuffisant('REFUSER', `  ${'x'.repeat(MOTIF_DECISION_MIN - 1)}  `)).toBe(false);
  });
});

describe('periodeCommencee — CA-7', () => {
  it('compte le premier jour comme commencé', () => {
    // À midi, la matinée est déjà prise : restituer le jour entier
    // créerait du solde.
    expect(periodeCommencee('2027-06-07', '2027-06-07')).toBe(true);
  });

  it('laisse annuler une période encore à venir', () => {
    expect(periodeCommencee('2027-06-08', '2027-06-07')).toBe(false);
  });

  it('franchit un changement d’année sans passer par Date', () => {
    expect(periodeCommencee('2026-12-31', '2027-01-01')).toBe(true);
  });
});

describe('schémas de décision', () => {
  it('laisse la validation sans motif', () => {
    expect(validerDemandeSchema.safeParse({}).success).toBe(true);
    expect(validerDemandeSchema.safeParse({ motif: null }).success).toBe(true);
  });

  it('refuse un refus sans motif — l’écran n’est pas le seul chemin', () => {
    expect(refuserDemandeSchema.safeParse({}).success).toBe(false);
    expect(refuserDemandeSchema.safeParse({ motif: 'court' }).success).toBe(false);
    expect(refuserDemandeSchema.safeParse({ motif: MOTIF }).success).toBe(true);
  });

  it('laisse l’annulation sans motif — l’obligation dépend de qui annule', () => {
    // Le schéma ne connaît pas la relation entre l'acteur et le dossier :
    // exiger ici aurait obligé l'employé à justifier le retrait de sa propre
    // demande (`HRP-064`, `EXI-ESP-06`).
    expect(annulerDemandeSchema.safeParse({}).success).toBe(true);
    expect(annulerDemandeSchema.safeParse({ motif: MOTIF }).success).toBe(true);
  });

  it('élague les espaces avant de mesurer', () => {
    const resultat = refuserDemandeSchema.safeParse({ motif: `  ${MOTIF}  ` });
    expect(resultat.success && resultat.data.motif).toBe(MOTIF);
  });
});

describe('STATUT_APRES_DECISION', () => {
  it('ne produit que des statuts du vocabulaire', () => {
    const statuts: readonly StatutDemande[] = STATUTS_DEMANDE;
    for (const decision of DECISIONS_DEMANDE as readonly DecisionDemande[]) {
      expect(statuts).toContain(STATUT_APRES_DECISION[decision]);
    }
  });
});

// ---------------------------------------------------------------------------
// HRP-064 — l'annulation
// ---------------------------------------------------------------------------

describe('regimeAnnulation — HRP-064', () => {
  const AUJOURDHUI = '2027-06-10';
  const regime = (
    statut: StatutDemande,
    debut: string,
    parLeDemandeur: boolean,
  ): ReturnType<typeof regimeAnnulation> =>
    regimeAnnulation({ statut, debut, aujourdhui: AUJOURDHUI, parLeDemandeur });

  it('ouvre à l’employé le retrait de sa demande en attente, sans motif — CA-1', () => {
    expect(regime('EN_ATTENTE', '2027-06-20', true)).toEqual({
      autorise: true,
      refus: null,
      motifObligatoire: false,
      prorata: false,
    });
  });

  it('laisse l’employé défaire une absence accordée qui n’a pas commencé — CA-2', () => {
    expect(regime('VALIDEE', '2027-06-11', true)).toEqual({
      autorise: true,
      refus: null,
      motifObligatoire: false,
      prorata: false,
    });
  });

  it('renvoie l’employé aux RH dès le premier jour de l’absence — CA-3', () => {
    // Le jour même compte comme commencé : à midi, la matinée est prise.
    const refuse = regime('VALIDEE', AUJOURDHUI, true);
    expect(refuse.autorise).toBe(false);
    expect(refuse.refus).toBe(REFUS_DECISION.ANNULATION_RESERVEE_RH);
    // Ce que les RH auront à fournir se lit dans le refus : l'écran peut
    // dire « voyez les RH, au prorata » plutôt que d'afficher un bouton gris.
    expect(refuse.motifObligatoire).toBe(true);
    expect(refuse.prorata).toBe(true);
  });

  it('exige un motif de tout tiers, quelle que soit la période — CA-6', () => {
    expect(regime('EN_ATTENTE', '2027-06-20', false).motifObligatoire).toBe(true);
    expect(regime('VALIDEE', '2027-06-20', false).motifObligatoire).toBe(true);
    expect(regime('VALIDEE', '2027-06-01', false).motifObligatoire).toBe(true);
  });

  it('ne proratise que ce qui a été pris — CA-6', () => {
    // Validée et commencée : une partie a été vécue, seul le reste revient.
    expect(regime('VALIDEE', '2027-06-01', false).prorata).toBe(true);
    // En attente, même commencée : rien n'a été consommé, tout revient.
    // Poser son congé en retard ne doit pas coûter les jours déjà passés.
    expect(regime('EN_ATTENTE', '2027-06-01', false).prorata).toBe(false);
  });

  it('refuse une demande déjà close, et le dit autrement — CA-5', () => {
    for (const statut of ['REFUSEE', 'ANNULEE'] as const) {
      const refuse = regime(statut, '2027-06-20', true);
      expect(refuse.autorise).toBe(false);
      // « Déjà traitée » se corrige en rafraîchissant, « réservée aux RH » en
      // décrochant son téléphone : deux codes, deux conduites.
      expect(refuse.refus).toBe(REFUS_DECISION.DEJA_TRAITEE);
    }
  });
});

describe('demiJourneesRestantes — CA-6', () => {
  const jours: JourDecompte[] = [
    { date: '2027-06-08', demiJournees: 2, motif: 'TRAVAILLE' },
    { date: '2027-06-09', demiJournees: 2, motif: 'TRAVAILLE' },
    { date: '2027-06-10', demiJournees: 2, motif: 'TRAVAILLE' },
    { date: '2027-06-11', demiJournees: 0, motif: 'FERIE', ferie: 'Fête' },
    { date: '2027-06-12', demiJournees: 1, motif: 'TRAVAILLE' },
  ];

  it('ne rend que les jours strictement postérieurs à aujourd’hui', () => {
    // Le 10 est en cours : il ne revient pas. Le férié du 11 ne comptait
    // déjà pas, et la demi-journée du 12 revient telle quelle.
    expect(demiJourneesRestantes(jours, '2027-06-10')).toBe(1);
  });

  it('rend tout quand l’absence est encore entière', () => {
    expect(demiJourneesRestantes(jours, '2027-06-07')).toBe(7);
  });

  it('ne rend rien une fois l’absence terminée', () => {
    expect(demiJourneesRestantes(jours, '2027-06-12')).toBe(0);
    expect(demiJourneesRestantes([], '2027-06-12')).toBe(0);
  });
});
