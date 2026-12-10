import { describe, expect, it } from 'vitest';
import { STATUTS_EVALUATION, type StatutEvaluation } from './campagne.schema';
import {
  MOTIFS_EVALUATION_FERMEE,
  MOTIF_FERMETURE_PAR_STATUT,
  MOTS_INTERDITS_ACCORD,
  commentaireEvalueSchema,
  motifFermeture,
  motsDAccord,
  priseDeConnaissanceAJour,
  priseDeConnaissanceSchema,
} from './mon-evaluation';

describe('HRP-090 — ce que le statut dit à lui seul', () => {
  it('couvre tous les statuts, sans négation', () => {
    expect(Object.keys(MOTIF_FERMETURE_PAR_STATUT).sort()).toEqual([...STATUTS_EVALUATION].sort());
  });

  it('ne rend que des motifs déclarés', () => {
    for (const statut of STATUTS_EVALUATION) {
      const motif = MOTIF_FERMETURE_PAR_STATUT[statut];
      if (motif !== null) expect(MOTIFS_EVALUATION_FERMEE).toContain(motif);
    }
  });

  it('n’ouvre que la finalisée', () => {
    const ouverts = STATUTS_EVALUATION.filter(
      (statut) => MOTIF_FERMETURE_PAR_STATUT[statut] === null,
    );
    expect(ouverts).toEqual(['FINALISEE']);
  });
});

describe('HRP-090 — RG-EVA-08, les deux conditions', () => {
  it('TST-019 : une évaluation soumise n’est pas visible, même d’une campagne publiante', () => {
    expect(motifFermeture('SOUMISE', true)).toBe('NON_FINALISEE');
  });

  it('CA-2 : finalisée et campagne publiante — rien ne ferme', () => {
    expect(motifFermeture('FINALISEE', true)).toBeNull();
  });

  it('CA-3 : finalisée mais campagne discrète — la politique, et elle seule', () => {
    expect(motifFermeture('FINALISEE', false)).toBe('POLITIQUE');
  });

  it('la politique ne masque pas ce qui n’existe pas encore', () => {
    // Le piège : une campagne discrète répondant « politique » sur un
    // brouillon ferait croire qu'une évaluation est arrêtée quelque part.
    expect(motifFermeture('BROUILLON', false)).toBe('NON_FINALISEE');
    expect(motifFermeture('A_FAIRE', false)).toBe('NON_FINALISEE');
  });

  it('une évaluation sans suite ne promet pas de finalisation', () => {
    expect(motifFermeture('NON_REALISEE', true)).toBe('SANS_SUITE');
    expect(motifFermeture('ANNULEE', true)).toBe('SANS_SUITE');
  });

  it('aucun statut ne reste sans réponse', () => {
    for (const statut of STATUTS_EVALUATION) {
      for (const publiante of [true, false]) {
        const motif = motifFermeture(statut as StatutEvaluation, publiante);
        if (motif !== null) expect(MOTIFS_EVALUATION_FERMEE).toContain(motif);
      }
    }
  });
});

describe('HRP-090 — CA-7, le cycle de finalisation', () => {
  const CYCLE = '2027-03-01T09:00:00.000Z';

  it('vaut pour le cycle où elle a été donnée', () => {
    expect(priseDeConnaissanceAJour(CYCLE, CYCLE)).toBe(true);
  });

  it('cesse de valoir après une nouvelle finalisation', () => {
    expect(priseDeConnaissanceAJour('2027-04-15T08:30:00.000Z', CYCLE)).toBe(false);
  });

  it('ne vaut rien sur une évaluation rouverte : `HRP-087` a effacé la date', () => {
    expect(priseDeConnaissanceAJour(null, CYCLE)).toBe(false);
  });

  it('absente, elle n’est pas à jour', () => {
    expect(priseDeConnaissanceAJour(CYCLE, null)).toBe(false);
  });
});

describe('HRP-090 — ce que les corps acceptent', () => {
  it('CA-6 : un commentaire vide n’en est pas un', () => {
    expect(commentaireEvalueSchema.safeParse({ contenu: '   ' }).success).toBe(false);
  });

  it('CA-6 : un désaccord est un commentaire comme un autre', () => {
    const lu = commentaireEvalueSchema.parse({ contenu: '  Je conteste la note du critère 2.  ' });
    expect(lu.contenu).toBe('Je conteste la note du critère 2.');
  });

  it('CA-4 : aucun champ ne se glisse à côté du texte', () => {
    expect(commentaireEvalueSchema.safeParse({ contenu: 'Vu.', nature: 'DESACCORD' }).success).toBe(
      false,
    );
  });

  it('CA-4 : la prise de connaissance n’accepte aucune donnée', () => {
    expect(priseDeConnaissanceSchema.safeParse({}).success).toBe(true);
    expect(priseDeConnaissanceSchema.safeParse({ accepte: true }).success).toBe(false);
  });
});

describe('HRP-090 — CA-4, le filet « accusé de lecture, jamais accord »', () => {
  /*
   * Le filet se vérifie **lui-même** avant d'être passé sur les libellés
   * réels (`HRP-074`, `HRP-085`) : un contrôle qui ne trouve jamais rien
   * passe aussi les écrans fautifs.
   */
  const FAUTIFS = [
    'J’accepte cette évaluation',
    'Accepter',
    'Je donne mon accord',
    'Approuver l’évaluation',
    'J’approuve le contenu',
    'J’adhère aux conclusions',
    'Je consens à cette notation',
    'Signer l’évaluation',
    'Valider ma prise de connaissance',
    'J’entérine ces résultats',
    'Je ratifie l’évaluation',
    'Je m’engage sur ces objectifs',
  ];

  const CONFORMES = [
    'J’ai pris connaissance de cette évaluation',
    'Prise de connaissance',
    'Confirmer la prise de connaissance',
    'Vous avez pris connaissance de cette évaluation le {date}',
    'Cette confirmation est un accusé de lecture : elle ne vaut pas acceptation', // piège volontaire
  ];

  it('attrape chaque libellé fautif, et nomme le mot', () => {
    for (const libelle of FAUTIFS) {
      const trouves = motsDAccord(libelle);
      expect(trouves.length, libelle).toBeGreaterThan(0);
    }
  });

  it('laisse passer un accusé de lecture', () => {
    for (const libelle of CONFORMES.slice(0, 4)) {
      expect(motsDAccord(libelle), libelle).toEqual([]);
    }
  });

  it('attrape même la phrase qui prétend démentir l’accord', () => {
    // « ne vaut pas acceptation » reste une phrase où le mot figure : la
    // nuance se perd à la lecture rapide, et c'est celle-là qu'on produira
    // au litige.
    expect(motsDAccord(CONFORMES[4] as string)).toContain('accept');
  });

  it('ignore accents et casse', () => {
    expect(motsDAccord('J’AGRÉE')).toContain('agré');
  });

  it('laisse passer « désaccord », que `CA-6` invite précisément à exprimer', () => {
    // Le piège d'une recherche par sous-chaîne : « désaccord » contient
    // « accord », et l'interdire aurait fermé le mot juste.
    expect(motsDAccord('Vous pouvez exprimer un désaccord.')).toEqual([]);
    expect(motsDAccord('Aucun évaluateur n’est désigné.')).toEqual([]);
    expect(motsDAccord('La consigne du critère')).toEqual([]);
  });

  it('ne déclare aucune racine en double', () => {
    expect(new Set(MOTS_INTERDITS_ACCORD).size).toBe(MOTS_INTERDITS_ACCORD.length);
  });
});
