import {
  INDICATEURS,
  phrasesVerifiables,
  referenceDe,
  type ChargeSynthese,
  type CodeIndicateur,
  type FaitTransmis,
} from '@hrp/shared';
import { DESCRIPTEUR_REDACTION_LOCALE, RedactionLocaleParGabarits } from './fournisseur';

/**
 * Le rédacteur local par gabarits (`HRP-131`).
 *
 * Déterministe, il ne sait rien de plus que la charge : chaque phrase qu'il
 * rend doit citer des faits **reçus** (`CA-2`), et rien de ce qu'il écrit ne
 * peut venir d'ailleurs (`CA-3`, `CA-6`).
 */
describe('HRP-131 — rédaction locale par gabarits', () => {
  const CADRE = { periode: { debut: '2026-01-01', fin: '2026-12-31' }, instant: '2026-12-11' };
  const redacteur = new RedactionLocaleParGabarits();

  let rang = 0;
  const fait = (
    code: CodeIndicateur,
    valeur: number,
    ligne: string | null = null,
  ): FaitTransmis => {
    rang += 1;
    const declaration = INDICATEURS[code];
    return {
      ref: `F${String(rang)}`,
      code,
      libelle: declaration.libelle,
      ligne,
      unite: declaration.unite,
      valeur,
      reference: referenceDe(declaration, CADRE),
      definition: declaration.definition,
    };
  };

  const charge = (faits: FaitTransmis[]): ChargeSynthese => ({
    porte: 'ENTREPRISE',
    periode: { ...CADRE.periode, bornes: 'INCLUSES' },
    instant: CADRE.instant,
    perimetre: { departement: null, site: null },
    faits,
  });

  const rediger = async (faits: FaitTransmis[]) => {
    const c = charge(faits);
    const phrases = await redacteur.rediger(c);
    // CA-2 — tout ce que le rédacteur rend se vérifie contre sa charge.
    expect(phrasesVerifiables(phrases, c).ecartees).toBe(0);
    return phrases;
  };

  beforeEach(() => {
    rang = 0;
  });

  it('se décrit comme local, sans transmission ni modèle', () => {
    expect(redacteur.descripteur).toBe(DESCRIPTEUR_REDACTION_LOCALE);
    expect(DESCRIPTEUR_REDACTION_LOCALE).toMatchObject({
      code: 'LOCAL_GABARITS',
      transmissionExterne: false,
      modele: null,
    });
  });

  it('une charge vide ne produit aucune phrase', async () => {
    expect(await rediger([])).toEqual([]);
  });

  it('effectifs, mouvements, turnover, absences et évaluations, chacun cité', async () => {
    const effectif = fait('effectif', 20);
    const entrees = fait('entrees', 2);
    const sorties = fait('sorties', 1);
    const turnover = fait('turnover', 1_250);
    const absences = fait('absence_jours', 57);
    const solde = fait('solde_moyen', 1_000);
    const completion = fait('completion_evaluations', 8_000);

    const phrases = await rediger([
      effectif,
      entrees,
      sorties,
      turnover,
      absences,
      solde,
      completion,
    ]);

    expect(phrases.map((p) => p.references)).toEqual([
      [effectif.ref, entrees.ref, sorties.ref],
      [turnover.ref],
      [absences.ref, solde.ref],
      [completion.ref],
    ]);
    expect(phrases[0]?.texte).toBe('Sur la période, effectif : 20, entrées : 2, sorties : 1.');
    expect(phrases[2]?.texte).toMatch(/^Les absences représentent .* ; le solde moyen de congés/u);
  });

  it('une phrase ne cite que les faits présents : le solde seul prend la majuscule', async () => {
    const solde = fait('solde_moyen', 1_000);
    const [phrase] = await rediger([solde]);
    expect(phrase?.texte).toMatch(/^Le solde moyen de congés est de 5\sj\.$/u);
    expect(phrase?.references).toEqual([solde.ref]);
  });

  it('les départements se disent par leurs deux extrêmes, pas par la liste', async () => {
    const total = fait('repartition_departement', 20);
    const produit = fait('repartition_departement', 12, 'Produit');
    const ventes = fait('repartition_departement', 8, 'Ventes');
    const phrases = await rediger([total, produit, ventes]);

    // Le total d'ensemble d'une répartition ne fait pas une phrase à lui seul.
    expect(phrases).toEqual([
      {
        texte:
          'Parmi les départements affichables, « Produit » est le plus important (12) et « Ventes » le plus petit (8).',
        references: [produit.ref, ventes.ref],
      },
    ]);
  });

  it('des départements de même effectif sont dits égaux, tous cités', async () => {
    const a = fait('repartition_departement', 6, 'Produit');
    const b = fait('repartition_departement', 6, 'Ventes');
    const [phrase] = await rediger([a, b]);
    expect(phrase).toEqual({
      texte: 'Les 2 départements affichables ont le même effectif (6).',
      references: [a.ref, b.ref],
    });
  });

  it('un seul département affichable ne se compare à rien', async () => {
    expect(await rediger([fait('repartition_departement', 6, 'Produit')])).toEqual([]);
  });

  it('la tranche de scores dominante, si elle compte quelqu’un', async () => {
    const haute = fait('distribution_scores', 7, '80–90 %');
    const basse = fait('distribution_scores', 2, '50–60 %');
    expect(await rediger([basse, haute])).toEqual([
      {
        texte: 'La tranche de scores la plus fréquente est 80–90 % (7).',
        references: [haute.ref],
      },
    ]);
    rang = 0;
    expect(await rediger([fait('distribution_scores', 0, '80–90 %')])).toEqual([]);
  });

  it('les points d’attention ne retiennent que les alertes non nulles', async () => {
    const absents = fait('absents_aujourdhui', 2);
    const documents = fait('documents_expirant', 0);
    const demandes = fait('demandes_en_attente', 3);
    const phrases = await rediger([absents, documents, demandes]);
    expect(phrases).toEqual([
      {
        texte:
          'Points d’attention à ce jour : en congé aujourd’hui (2), demandes de congé en attente (3).',
        references: [absents.ref, demandes.ref],
      },
    ]);
  });

  it('un fait resté sans phrase est dit tel quel — sauf une alerte nulle ou un total de répartition', async () => {
    const retard = fait('evaluations_en_retard', 0);
    const repartition = fait('repartition_departement', 20);
    /*
     * Tous les codes du registre ont aujourd'hui leur gabarit : le repli
     * protège l'indicateur qu'on ajoutera demain. On le simule par un code
     * hors registre — la synthèse ne doit pas taire en silence ce qu'elle a
     * reçu sans savoir le mettre en phrase.
     */
    const nouveau: FaitTransmis = {
      ...fait('effectif', 4),
      code: 'indicateur_de_demain' as CodeIndicateur,
      libelle: 'Indicateur de demain',
    };
    const phrases = await rediger([retard, repartition, nouveau]);
    expect(phrases).toEqual([{ texte: 'Indicateur de demain : 4.', references: [nouveau.ref] }]);
  });
});
