import {
  CATEGORIES,
  CATEGORIES_RETENTION,
  type AncrageRetention,
  type CategorieRetention,
  type TraitementRetention,
} from '../confidentialite/retention';
import {
  CODES_SOUS_TRAITANT,
  SOUS_TRAITANTS,
  documentationManquante,
  type StatutSousTraitant,
} from './sous-traitants';
import {
  CODES_TRAITEMENT,
  LIBELLES_PERSONNES,
  TRAITEMENTS,
  VALIDATIONS_JURIDIQUES,
} from './traitements';

/**
 * Rendu et contrôle du registre des traitements (`HRP-137`, `CA-5`, `CA-6`).
 *
 * Le document `docs/conformite/registre-traitements.md` est **rendu** par
 * `rendreRegistre` et jamais écrit à la main ; `pnpm conformite` échoue s'il
 * ne correspond plus à la déclaration — un traitement ajouté au code sans que
 * le registre suive est exactement le registre périmé qu'un client découvre
 * en lisant le document et non le produit.
 *
 * Le rendu est **déterministe** : aucune date du jour n'y entre, sans quoi le
 * document changerait à chaque passage et le contrôle de fraîcheur ne
 * pourrait rien comparer.
 */

export const NIVEAUX_ANOMALIE_REGISTRE = ['BLOQUANT', 'A_DOCUMENTER'] as const;
export type NiveauAnomalieRegistre = (typeof NIVEAUX_ANOMALIE_REGISTRE)[number];

export interface AnomalieRegistre {
  niveau: NiveauAnomalieRegistre;
  message: string;
}

/**
 * Ce que le registre ne tient pas encore.
 *
 * Deux niveaux et non un (`HRP-079`, même arbitrage) : un fournisseur **en
 * service** sans contrat ni région est une faute qui bloque, un fournisseur
 * **prévu** qu'on n'a pas encore choisi est un travail à venir — le faire
 * bloquer aurait rendu le contrôle rouge pendant toute la construction,
 * c'est-à-dire ignoré.
 */
export function anomaliesRegistre(): AnomalieRegistre[] {
  const anomalies: AnomalieRegistre[] = [];

  for (const code of CODES_SOUS_TRAITANT) {
    const sousTraitant = SOUS_TRAITANTS[code];
    const manquants = documentationManquante(sousTraitant);
    if (manquants.length === 0) continue;
    anomalies.push({
      niveau: sousTraitant.statut === 'EN_SERVICE' ? 'BLOQUANT' : 'A_DOCUMENTER',
      message: `Sous-traitant « ${code} » (${sousTraitant.statut}) : ${manquants.join(', ')} à documenter (CA-6).`,
    });
  }

  // Une catégorie de rétention qu'aucun traitement ne cite règle une durée
  // sur des données dont personne n'a dit pourquoi on les tient.
  const citees = new Set<CategorieRetention>(
    CODES_TRAITEMENT.flatMap((code) => TRAITEMENTS[code].retention),
  );
  for (const categorie of CATEGORIES_RETENTION) {
    if (!citees.has(categorie)) {
      anomalies.push({
        niveau: 'BLOQUANT',
        message: `Catégorie de rétention « ${categorie} » citée par aucun traitement (CA-5).`,
      });
    }
  }

  for (const code of CODES_TRAITEMENT) {
    const traitement = TRAITEMENTS[code];
    if (traitement.retention.length === 0 && traitement.conservation === null) {
      anomalies.push({
        niveau: 'BLOQUANT',
        message: `Traitement « ${code} » : ni catégorie de rétention ni conservation déclarée (CA-5).`,
      });
    }
    if (traitement.dureeADecider) {
      anomalies.push({
        niveau: 'A_DOCUMENTER',
        message: `Traitement « ${code} » : durée de conservation à décider — ${traitement.conservation ?? 'aucune précision'}.`,
      });
    }
  }

  if (VALIDATIONS_JURIDIQUES.length === 0) {
    anomalies.push({
      niveau: 'A_DOCUMENTER',
      message:
        'Bases légales, mentions d’information et conditions non validées juridiquement (CA-7).',
    });
  }

  return anomalies;
}

// ---------------------------------------------------------------------------
// Rendu
// ---------------------------------------------------------------------------

const LIBELLES_TRAITEMENT_RETENTION: Readonly<Record<TraitementRetention, string>> = {
  ANONYMISER: 'anonymisé',
  SUPPRIMER: 'supprimé',
};

const LIBELLES_ANCRAGE: Readonly<Record<AncrageRetention, string>> = {
  DEPART: 'après le départ',
  CLOTURE: 'après la clôture',
  ECRITURE: 'après l’écriture',
};

const LIBELLES_STATUT: Readonly<Record<StatutSousTraitant, string>> = {
  EN_SERVICE: 'En service',
  PREVU: 'Prévu',
  NON_RETENU: 'Non retenu',
};

const A_DOCUMENTER = '_à documenter_';

function cellule(texte: string): string {
  return texte.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function duree(categorie: CategorieRetention): string {
  const definition = CATEGORIES[categorie];
  const mois = definition.moisIndicatifs;
  const libelle = mois % 12 === 0 ? `${mois / 12} an${mois / 12 > 1 ? 's' : ''}` : `${mois} mois`;
  return `${LIBELLES_TRAITEMENT_RETENTION[definition.traitement]} ${libelle} ${LIBELLES_ANCRAGE[definition.ancrage]}`;
}

export function rendreRegistre(): string {
  const lignes: string[] = [];
  const ajouter = (...texte: string[]) => lignes.push(...texte);

  ajouter(
    '<!-- Document généré par `pnpm conformite -- --ecrire` depuis `packages/shared/src/conformite/`. Ne pas éditer à la main. -->',
    '',
    '# Registre des traitements',
    '',
    '`HRP-137` · `NFR-CMP-01` · `CA-5`, `CA-6`, `CA-7`',
    '',
    '**Qualification.** L’entreprise cliente est **responsable du traitement** des données de son personnel ; l’éditeur de la plateforme agit comme **sous-traitant**. Les fournisseurs recensés plus bas sont des sous-traitants **ultérieurs**. Le fournisseur d’identité d’une entreprise (`HRP-133`) et son outil de paie (`HRP-134`) sont choisis et branchés par elle : ce sont ses destinataires, pas ceux de l’éditeur.',
    '',
    '**Statut juridique.** ' +
      (VALIDATIONS_JURIDIQUES.length === 0
        ? 'Aucune validation juridique à ce jour. Les bases légales sont **proposées**, les durées sont **indicatives** (`HRP-099`), et les points juridiques relèvent d’un juriste par pays cible.'
        : `Validé par : ${VALIDATIONS_JURIDIQUES.map((v) => `${v.par} (${v.pays}, ${v.le}, ${v.portee})`).join(' ; ')}.`),
    '',
    '## Traitements',
    '',
  );

  for (const code of CODES_TRAITEMENT) {
    const t = TRAITEMENTS[code];
    ajouter(
      `### ${t.finalite}`,
      '',
      `- **Code** : \`${t.code}\` — ${t.tickets.map((ticket) => `\`${ticket}\``).join(', ')}`,
      `- **Personnes concernées** : ${t.personnes.map((p) => LIBELLES_PERSONNES[p]).join(' ; ')}`,
      `- **Données** : ${t.donnees}`,
      `- **Précaution** : ${t.sensibles ?? '—'}`,
      `- **Base légale proposée** : ${t.baseLegaleProposee}`,
      `- **Accès** : ${t.acces}`,
      `- **Conservation** : ${
        t.retention.length === 0
          ? '—'
          : t.retention.map((c) => `\`${c}\` (${duree(c)})`).join(' ; ')
      }${t.conservation === null ? '' : ` — ${t.dureeADecider ? '**à décider** : ' : ''}${t.conservation}`}`,
      `- **Sous-traitants** : ${t.sousTraitants.map((s) => `\`${s}\``).join(', ')}`,
      '',
    );
  }

  ajouter(
    '## Durées de conservation',
    '',
    'Réglées par entreprise sur l’écran `CFG-PRV-001` ; sans réglage, **rien n’est purgé**. Les durées ci-dessous sont les valeurs indicatives proposées par défaut.',
    '',
    '| Catégorie | Traitement à l’échéance | Durée indicative |',
    '| --- | --- | --- |',
    ...CATEGORIES_RETENTION.map(
      (c) =>
        `| \`${c}\` | ${LIBELLES_TRAITEMENT_RETENTION[CATEGORIES[c].traitement]} | ${duree(c)} |`,
    ),
    '',
    '## Sous-traitants ultérieurs',
    '',
    '| Rôle | Statut | Fournisseur | Région | Contrat | Transfert hors EEE | Aujourd’hui | Ticket |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...CODES_SOUS_TRAITANT.map((code) => {
      const s = SOUS_TRAITANTS[code];
      const sansObjet = s.statut === 'NON_RETENU' ? '—' : A_DOCUMENTER;
      const colonnes = [
        cellule(s.role),
        LIBELLES_STATUT[s.statut],
        s.fournisseur ?? sansObjet,
        s.region ?? sansObjet,
        s.contrat === null ? sansObjet : `${s.contrat.reference} (${s.contrat.signeLe})`,
        s.transfertHorsEee === null ? sansObjet : s.transfertHorsEee ? 'Oui' : 'Non',
        cellule(s.aujourdhui),
        `\`${s.ticket}\``,
      ];
      return `| ${colonnes.join(' | ')} |`;
    }),
    '',
    'Données confiées :',
    '',
    ...CODES_SOUS_TRAITANT.map((code) => `- \`${code}\` — ${SOUS_TRAITANTS[code].donnees}`),
    '',
    '## Points ouverts',
    '',
  );

  const anomalies = anomaliesRegistre();
  if (anomalies.length === 0) {
    ajouter('Aucun.', '');
  } else {
    ajouter(
      ...anomalies.map(
        (a) => `- **${a.niveau === 'BLOQUANT' ? 'Bloquant' : 'À documenter'}** — ${a.message}`,
      ),
      '',
    );
  }

  return lignes.join('\n');
}
