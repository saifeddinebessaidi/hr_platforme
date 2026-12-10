import {
  REPARTITIONS_TRANSMISES,
  valeurLisible,
  type ChargeSynthese,
  type CodeIndicateur,
  type DescripteurFournisseurSynthese,
  type FaitTransmis,
  type PhraseSynthese,
} from '@hrp/shared';

/**
 * Le rédacteur d'une synthèse (`HRP-131`) — une **interface**, comme le
 * fournisseur d'extraction de `HRP-130`.
 *
 * Il ne reçoit qu'une `ChargeSynthese` : des agrégats déjà filtrés par la
 * portée et passés au seuil (`CA-1`, `CA-3`, `CA-4`). Il rend des phrases
 * **qui citent leurs faits** par `ref` ; ce qui n'en cite pas est écarté par
 * le service, quel que soit le rédacteur (`CA-2`).
 */
export const FOURNISSEUR_SYNTHESE = Symbol('FOURNISSEUR_SYNTHESE');

export interface FournisseurSynthese {
  readonly descripteur: DescripteurFournisseurSynthese;
  rediger(charge: ChargeSynthese): Promise<PhraseSynthese[]>;
}

/**
 * Le seul rédacteur livré : **local, par gabarits**.
 *
 * La règle du projet interdit d'appeler un modèle extérieur — aucune donnée
 * ne sort du poste. Ce rédacteur assemble des phrases déterministes à partir
 * des faits reçus : il ne sait rien de plus que la charge, ce qui en fait
 * aussi l'étalon contre lequel un rédacteur à modèle se compare un jour.
 */
export const DESCRIPTEUR_REDACTION_LOCALE: DescripteurFournisseurSynthese = {
  code: 'LOCAL_GABARITS',
  nom: 'Rédaction locale par gabarits',
  hebergement: 'Serveur de la plateforme — aucun service extérieur n’est appelé',
  region: 'Celle de l’hébergement de la plateforme',
  conservation:
    'Aucune : les agrégats sont mis en phrases en mémoire puis oubliés. La synthèse n’est pas enregistrée ; seule la trace d’audit (périmètre et indicateurs utilisés) est conservée.',
  transmissionExterne: false,
  modele: null,
};

type ParCode = Map<CodeIndicateur, FaitTransmis>;

function lu(fait: FaitTransmis): string {
  return valeurLisible(fait.valeur, fait.unite);
}

/** Une phrase n'existe que si **tous** les faits qu'elle cite existent. */
function phraseSi(
  faits: readonly (FaitTransmis | undefined)[],
  ecrire: (presents: FaitTransmis[]) => string,
): PhraseSynthese | null {
  const presents = faits.filter((fait): fait is FaitTransmis => fait !== undefined);
  if (presents.length === 0) return null;
  return { texte: ecrire(presents), references: presents.map((fait) => fait.ref) };
}

export class RedactionLocaleParGabarits implements FournisseurSynthese {
  readonly descripteur = DESCRIPTEUR_REDACTION_LOCALE;

  rediger(charge: ChargeSynthese): Promise<PhraseSynthese[]> {
    const ensemble: ParCode = new Map(
      charge.faits.filter((fait) => fait.ligne === null).map((fait) => [fait.code, fait]),
    );
    const lignes = (code: CodeIndicateur): FaitTransmis[] =>
      charge.faits.filter((fait) => fait.code === code && fait.ligne !== null);
    const utilises = new Set<string>();
    const phrases: PhraseSynthese[] = [];
    const ajouter = (phrase: PhraseSynthese | null): void => {
      if (phrase === null) return;
      phrase.references.forEach((ref) => utilises.add(ref));
      phrases.push(phrase);
    };

    // Effectifs et mouvements.
    ajouter(
      phraseSi(
        [ensemble.get('effectif'), ensemble.get('entrees'), ensemble.get('sorties')],
        (presents) =>
          `Sur la période, ${presents
            .map((fait) => `${fait.libelle.toLowerCase()} : ${lu(fait)}`)
            .join(', ')}.`,
      ),
    );
    const turnover = ensemble.get('turnover');
    if (turnover) {
      ajouter({
        texte: `Le turnover s’établit à ${lu(turnover)}.`,
        references: [turnover.ref],
      });
    }

    // Répartition par département : les deux extrêmes, pas la liste.
    const departements = [...lignes('repartition_departement')].sort((a, b) => b.valeur - a.valeur);
    if (departements.length >= 2) {
      const plus = departements[0];
      const moins = departements[departements.length - 1];
      if (plus && moins && plus.valeur === moins.valeur) {
        ajouter({
          texte: `Les ${String(departements.length)} départements affichables ont le même effectif (${lu(plus)}).`,
          references: departements.map((fait) => fait.ref),
        });
      } else if (plus && moins) {
        ajouter({
          texte: `Parmi les départements affichables, « ${plus.ligne ?? ''} » est le plus important (${lu(plus)}) et « ${moins.ligne ?? ''} » le plus petit (${lu(moins)}).`,
          references: [plus.ref, moins.ref],
        });
      }
    }

    // Absences.
    ajouter(
      phraseSi([ensemble.get('absence_jours'), ensemble.get('solde_moyen')], (presents) =>
        presents
          .map((fait) =>
            fait.code === 'absence_jours'
              ? `Les absences représentent ${lu(fait)} par personne sur la période`
              : `le solde moyen de congés est de ${lu(fait)}`,
          )
          .join(' ; ')
          .replace(/^./, (c) => c.toUpperCase())
          .concat('.'),
      ),
    );

    // Performance.
    const completion = ensemble.get('completion_evaluations');
    if (completion) {
      ajouter({
        texte: `Le taux de réalisation des évaluations atteint ${lu(completion)}.`,
        references: [completion.ref],
      });
    }
    const tranches = [...lignes('distribution_scores')].sort((a, b) => b.valeur - a.valeur);
    const dominante = tranches[0];
    if (dominante && dominante.valeur > 0) {
      ajouter({
        texte: `La tranche de scores la plus fréquente est ${dominante.ligne ?? ''} (${lu(dominante)}).`,
        references: [dominante.ref],
      });
    }

    // Points d'attention : les seuls indicateurs d'instant non nuls.
    const alertes = (
      [
        'absents_aujourdhui',
        'absences_a_venir',
        'documents_expirant',
        'evaluations_en_retard',
        'demandes_en_attente',
      ] as const
    )
      .map((code) => ensemble.get(code))
      .filter((fait): fait is FaitTransmis => fait !== undefined && fait.valeur > 0);
    if (alertes.length > 0) {
      ajouter({
        texte: `Points d’attention à ce jour : ${alertes
          .map((fait) => `${fait.libelle.toLowerCase()} (${lu(fait)})`)
          .join(', ')}.`,
        references: alertes.map((fait) => fait.ref),
      });
    }

    // Tout fait d'ensemble resté sans phrase est dit tel quel : la synthèse
    // ne choisit pas en silence ce qu'elle tait.
    for (const fait of ensemble.values()) {
      if (utilises.has(fait.ref)) continue;
      // Une répartition se dit par ses lignes : son total d'ensemble, seul,
      // ne décrit rien qu'une autre phrase n'ait déjà dit.
      if (REPARTITIONS_TRANSMISES.includes(fait.code)) continue;
      if (fait.reference.type === 'INSTANT' && fait.valeur === 0) continue;
      ajouter({ texte: `${fait.libelle} : ${lu(fait)}.`, references: [fait.ref] });
    }

    return Promise.resolve(phrases);
  }
}
