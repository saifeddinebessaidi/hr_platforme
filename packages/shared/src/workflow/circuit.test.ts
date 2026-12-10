import { describe, expect, it } from 'vitest';
import {
  CHAMPS_PAR_DOMAINE,
  DOMAINES_WORKFLOW,
  ETAPES_MAX,
  OPERATEURS_ORDONNES,
  REFUS_WORKFLOW,
  TYPES_VALIDEUR_AVEC_REFERENCE,
  TYPES_VALIDEUR_ETAPE,
  cheminDeLaDemande,
  conditionRemplie,
  creerWorkflowSchema,
  prochaineEtape,
  type EtapeWorkflow,
} from './circuit';

/** Le circuit de `CA-2` et `CA-3` : manager, puis RH au-delà de dix jours. */
const DEUX_ETAPES: EtapeWorkflow[] = [
  { position: 1, typeValideur: 'MANAGER', valideurRef: null, condition: null, echeanceJours: 2 },
  {
    position: 2,
    typeValideur: 'RH',
    valideurRef: null,
    condition: { champ: 'dureeJours', operateur: 'SUP', valeur: 10 },
    echeanceJours: 5,
  },
];

describe('conditionRemplie', () => {
  it('rend vrai sans condition — une étape inconditionnelle s’applique', () => {
    // `null` veut dire « toujours », pas « jamais ».
    expect(conditionRemplie(null, {})).toBe(true);
    expect(conditionRemplie(undefined, { dureeJours: 3 })).toBe(true);
  });

  it('compare les nombres dans les deux sens', () => {
    const faits = { dureeJours: 10 };
    expect(conditionRemplie({ champ: 'dureeJours', operateur: 'SUP', valeur: 10 }, faits)).toBe(
      false,
    );
    expect(
      conditionRemplie({ champ: 'dureeJours', operateur: 'SUP_EGAL', valeur: 10 }, faits),
    ).toBe(true);
    expect(conditionRemplie({ champ: 'dureeJours', operateur: 'INF', valeur: 11 }, faits)).toBe(
      true,
    );
    expect(conditionRemplie({ champ: 'dureeJours', operateur: 'EGAL', valeur: 10 }, faits)).toBe(
      true,
    );
    expect(
      conditionRemplie({ champ: 'dureeJours', operateur: 'DIFFERENT', valeur: 10 }, faits),
    ).toBe(false);
  });

  it('ne compare les textes que par égalité', () => {
    const faits = { typeCongeCode: 'CP' };
    expect(
      conditionRemplie({ champ: 'typeCongeCode', operateur: 'EGAL', valeur: 'CP' }, faits),
    ).toBe(true);
    expect(
      conditionRemplie({ champ: 'typeCongeCode', operateur: 'DIFFERENT', valeur: 'MAL' }, faits),
    ).toBe(true);
    // Un ordre alphabétique aurait répondu « oui » sans rien vouloir dire.
    expect(
      conditionRemplie({ champ: 'typeCongeCode', operateur: 'SUP', valeur: 'AA' }, faits),
    ).toBe(false);
  });

  it('rend faux sur un fait absent, sans lever', () => {
    // Faire échouer la soumission mettrait l'employé devant une erreur qu'il
    // ne peut pas corriger.
    expect(conditionRemplie({ champ: 'montant', operateur: 'SUP', valeur: 1 }, {})).toBe(false);
  });
});

describe('prochaineEtape — CA-2, CA-3', () => {
  it('commence par la première étape applicable', () => {
    expect(prochaineEtape(DEUX_ETAPES, { dureeJours: 5 }, null)?.position).toBe(1);
  });

  it('finalise une demande courte après la première étape — CA-2', () => {
    // Cinq jours : la seconde étape ne la vise pas, et ne doit pas la bloquer.
    expect(prochaineEtape(DEUX_ETAPES, { dureeJours: 5 }, 1)).toBeNull();
  });

  it('enchaîne sur la seconde étape pour une demande longue — CA-3', () => {
    const suivante = prochaineEtape(DEUX_ETAPES, { dureeJours: 15 }, 1);
    expect(suivante?.position).toBe(2);
    expect(suivante?.typeValideur).toBe('RH');
  });

  it('finalise après la dernière étape', () => {
    expect(prochaineEtape(DEUX_ETAPES, { dureeJours: 15 }, 2)).toBeNull();
  });

  it('saute une étape non applicable au lieu de s’arrêter dessus', () => {
    const avecTrou: EtapeWorkflow[] = [
      DEUX_ETAPES[0]!,
      {
        position: 2,
        typeValideur: 'ROLE',
        valideurRef: 'r-1',
        condition: { champ: 'dureeJours', operateur: 'SUP', valeur: 30 },
        echeanceJours: null,
      },
      { position: 3, typeValideur: 'RH', valideurRef: null, condition: null, echeanceJours: null },
    ];
    // Quinze jours : l'étape 2 ne s'applique pas, l'étape 3 si.
    expect(prochaineEtape(avecTrou, { dureeJours: 15 }, 1)?.position).toBe(3);
  });

  it('trie les étapes plutôt que de s’en remettre à leur ordre d’arrivée', () => {
    const desordre = [...DEUX_ETAPES].reverse();
    expect(prochaineEtape(desordre, { dureeJours: 15 }, null)?.position).toBe(1);
  });

  it('ne rend rien d’un circuit vide — le défaut est ailleurs', () => {
    expect(prochaineEtape([], { dureeJours: 15 }, null)).toBeNull();
  });
});

describe('cheminDeLaDemande', () => {
  it('rend le parcours entier, dans l’ordre', () => {
    expect(cheminDeLaDemande(DEUX_ETAPES, { dureeJours: 15 }).map((e) => e.position)).toEqual([
      1, 2,
    ]);
    expect(cheminDeLaDemande(DEUX_ETAPES, { dureeJours: 5 }).map((e) => e.position)).toEqual([1]);
  });
});

describe('creerWorkflowSchema — CA-7', () => {
  const etapeManager = { typeValideur: 'MANAGER' as const };

  it('refuse un circuit sans étape', () => {
    // Un circuit vide ne validerait rien et laisserait les demandes sans
    // destinataire : le refus est au schéma, donc opposé à tout appelant.
    expect(creerWorkflowSchema.safeParse({ domaine: 'CONGES', etapes: [] }).success).toBe(false);
  });

  it('accepte un circuit à une étape « manager direct » — CA-1', () => {
    expect(
      creerWorkflowSchema.safeParse({ domaine: 'CONGES', etapes: [etapeManager] }).success,
    ).toBe(true);
  });

  it('borne le nombre d’étapes', () => {
    const trop = Array.from({ length: ETAPES_MAX + 1 }, () => etapeManager);
    expect(creerWorkflowSchema.safeParse({ domaine: 'CONGES', etapes: trop }).success).toBe(false);
  });

  it('exige une référence pour un rôle, et l’interdit pour un manager', () => {
    expect(
      creerWorkflowSchema.safeParse({
        domaine: 'CONGES',
        etapes: [{ typeValideur: 'ROLE' }],
      }).success,
    ).toBe(false);

    expect(
      creerWorkflowSchema.safeParse({
        domaine: 'CONGES',
        etapes: [{ typeValideur: 'MANAGER', valideurRef: '01a22bbc-ac1d-71aa-9304-07de1c135f17' }],
      }).success,
    ).toBe(false);
  });

  it('refuse un champ qui n’existe pas dans le domaine', () => {
    const resultat = creerWorkflowSchema.safeParse({
      domaine: 'CONGES',
      etapes: [
        { typeValideur: 'RH', condition: { champ: 'montant', operateur: 'SUP', valeur: 10 } },
      ],
    });
    expect(resultat.success).toBe(false);
    expect(JSON.stringify(resultat)).toContain(REFUS_WORKFLOW.CHAMP_INCONNU);
  });

  it('refuse un « supérieur à » sur un champ sans ordre', () => {
    const resultat = creerWorkflowSchema.safeParse({
      domaine: 'CONGES',
      etapes: [
        {
          typeValideur: 'RH',
          condition: { champ: 'typeCongeCode', operateur: 'SUP', valeur: 'CP' },
        },
      ],
    });
    expect(resultat.success).toBe(false);
    expect(JSON.stringify(resultat)).toContain(REFUS_WORKFLOW.OPERATEUR_INADAPTE);
  });

  it('refuse un texte là où le champ attend un nombre', () => {
    expect(
      creerWorkflowSchema.safeParse({
        domaine: 'CONGES',
        etapes: [
          {
            typeValideur: 'RH',
            condition: { champ: 'dureeJours', operateur: 'SUP', valeur: 'dix' },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('accepte le circuit de CA-2 et CA-3', () => {
    expect(
      creerWorkflowSchema.safeParse({
        domaine: 'CONGES',
        etapes: [
          { typeValideur: 'MANAGER', echeanceJours: 2 },
          {
            typeValideur: 'RH',
            condition: { champ: 'dureeJours', operateur: 'SUP', valeur: 10 },
            echeanceJours: 5,
          },
        ],
      }).success,
    ).toBe(true);
  });
});

describe('cohérence du vocabulaire', () => {
  it('ne déclare une référence que pour les types qui en désignent une', () => {
    const connus: readonly string[] = TYPES_VALIDEUR_ETAPE;
    for (const type of TYPES_VALIDEUR_AVEC_REFERENCE) expect(connus).toContain(type);
    // `RH` est une population : elle ne se nomme pas (`HRP-063`).
    expect(TYPES_VALIDEUR_AVEC_REFERENCE).not.toContain('RH');
  });

  it('donne des champs à chaque domaine', () => {
    for (const domaine of DOMAINES_WORKFLOW) {
      expect(Object.keys(CHAMPS_PAR_DOMAINE[domaine]).length).toBeGreaterThan(0);
    }
  });

  it('n’ordonne que des opérateurs d’ordre', () => {
    expect(OPERATEURS_ORDONNES).not.toContain('EGAL');
    expect(OPERATEURS_ORDONNES).not.toContain('DIFFERENT');
  });
});
