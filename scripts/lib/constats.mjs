/**
 * Règles du registre des constats d'intrusion (`HRP-137`, `CA-2` à `CA-4`).
 *
 * Fonctions pures : elles prennent le registre, une date du jour et un moyen
 * de lire un fichier, et rendent des **verdicts**. C'est ce qui permet au
 * script de les éprouver sur des constats fabriqués avant de les passer sur le
 * vrai registre — un contrôle qui ne trouve jamais rien passe aussi un
 * registre fautif (`HRP-074`, `HRP-085`, `HRP-101`).
 *
 * Quatre décisions portent ces règles.
 *
 * **Une critique ne s'accepte pas.** `CA-2` dit « aucune vulnérabilité
 * critique ne reste ouverte » et le plan de release en fait une condition de
 * mise en production : une acceptation de risque sur une critique est une
 * critique ouverte avec une signature en dessous.
 *
 * **Une élevée se corrige ou s'accepte par écrit, daté, avec une échéance de
 * revue** (`CA-3`). L'échéance est une assertion : passée, l'acceptation est
 * périmée et le contrôle échoue — une acceptation sans fin est un oubli signé
 * (`HRP-101`, même règle sur la fraîcheur du registre d'avis).
 *
 * **Une correction se prouve par un test qui cite le constat** (`CA-4`) : la
 * preuve est la citation de l'identifiant dans un fichier de test existant,
 * l'usage que `HRP-100` a formalisé pour les scénarios de la documentation.
 * Un chemin qui n'existe plus ou un test qui ne nomme pas le constat ne prouve
 * rien.
 *
 * **Les listes sont déclarées** — sévérités, statuts, scénarios —, jamais
 * « tout sauf » (`HRP-080`) : une sévérité inconnue est une faute de saisie
 * qu'on signale, pas un niveau qu'on devine.
 */

export const SEVERITES = ['critique', 'elevee', 'moyenne', 'faible', 'information'];
export const STATUTS = ['ouvert', 'corrige', 'accepte', 'non_reproductible'];

/** Les scénarios prioritaires du périmètre (`docs/securite/intrusion/perimetre.md`). */
export const SCENARIOS = [
  'ISOLATION_TENANT',
  'ESCALADE_ROLE',
  'MANIPULATION_IDENTIFIANT',
  'REJEU_LIEN_SIGNE',
  'CLOISONNEMENT_OPERATEUR',
  'INJECTION',
  'AUTHENTIFICATION',
  'AUTRE',
];

/** Une acceptation de risque se justifie, comme une réouverture (`HRP-087`). */
export const MOTIF_ACCEPTATION_MIN = 20;

/** Au-delà, une acceptation n'est plus une décision mais une habitude. */
export const ACCEPTATION_DUREE_MAX_JOURS = 365;

const MOTIF_ID = /^PEN-\d{4}-\d{3}$/;
const MOTIF_DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateValide(valeur) {
  if (typeof valeur !== 'string' || !MOTIF_DATE.test(valeur)) return false;
  const date = new Date(`${valeur}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === valeur;
}

function joursEntre(debut, fin) {
  return Math.round(
    (Date.parse(`${fin}T00:00:00Z`) - Date.parse(`${debut}T00:00:00Z`)) / 86_400_000,
  );
}

/**
 * Le verdict d'un constat : `null` s'il est en règle, sinon la **règle** en
 * cause et un message — la règle sert aux épreuves, le message au lecteur.
 *
 * @param {object} constat
 * @param {{ aujourdhui: string, prestations: Set<string>, lireFichier: (chemin: string) => string | null }} contexte
 */
export function verdictConstat(constat, contexte) {
  const id = constat?.id;
  const refus = (regle, message) => ({
    regle,
    message: `${id ?? '(sans identifiant)'} — ${message}`,
  });

  if (typeof id !== 'string' || !MOTIF_ID.test(id)) {
    return refus('forme', 'identifiant attendu au format PEN-AAAA-NNN.');
  }
  if (!contexte.prestations.has(constat.prestation)) {
    return refus('forme', `prestation « ${constat.prestation} » inconnue du registre.`);
  }
  if (!SEVERITES.includes(constat.severite)) {
    return refus('forme', `sévérité « ${constat.severite} » hors de la liste déclarée.`);
  }
  if (!STATUTS.includes(constat.statut)) {
    return refus('forme', `statut « ${constat.statut} » hors de la liste déclarée.`);
  }
  if (!SCENARIOS.includes(constat.scenario)) {
    return refus('forme', `scénario « ${constat.scenario} » hors du périmètre déclaré.`);
  }

  if (
    constat.severite === 'critique' &&
    constat.statut !== 'corrige' &&
    constat.statut !== 'non_reproductible'
  ) {
    return refus(
      'critique-ouverte',
      `vulnérabilité critique ${constat.statut} (CA-2) — une critique se corrige, elle ne s'accepte pas.`,
    );
  }
  if (constat.severite === 'elevee' && constat.statut === 'ouvert') {
    return refus(
      'elevee-ouverte',
      'vulnérabilité élevée ni corrigée ni acceptée par écrit (CA-3).',
    );
  }

  if (constat.statut === 'accepte') {
    const a = constat.acceptation;
    if (!a || typeof a.par !== 'string' || a.par.trim() === '') {
      return refus('acceptation', 'acceptation de risque sans signataire (CA-3).');
    }
    if (!dateValide(a.le) || !dateValide(a.revoirLe)) {
      return refus(
        'acceptation',
        'acceptation de risque sans date valide ou sans échéance de revue (CA-3).',
      );
    }
    if (typeof a.motif !== 'string' || a.motif.trim().length < MOTIF_ACCEPTATION_MIN) {
      return refus(
        'acceptation',
        `motif d'acceptation de moins de ${MOTIF_ACCEPTATION_MIN} caractères (CA-3).`,
      );
    }
    const duree = joursEntre(a.le, a.revoirLe);
    if (duree <= 0 || duree > ACCEPTATION_DUREE_MAX_JOURS) {
      return refus(
        'acceptation',
        `échéance de revue hors de ]0, ${ACCEPTATION_DUREE_MAX_JOURS}] jours après l'acceptation.`,
      );
    }
    if (a.le > contexte.aujourdhui) {
      return refus('acceptation', 'acceptation datée dans le futur.');
    }
    if (a.revoirLe < contexte.aujourdhui) {
      return refus('acceptation-perimee', `acceptation à revoir depuis le ${a.revoirLe} (CA-3).`);
    }
  }

  if (constat.statut === 'corrige') {
    const c = constat.correction;
    if (!c || typeof c.ticket !== 'string' || !dateValide(c.livreLe)) {
      return refus('correction', 'correction sans ticket ou sans date de livraison.');
    }
    if (!Array.isArray(c.tests) || c.tests.length === 0) {
      return refus('test-absent', 'correction sans test de non-régression (CA-4).');
    }
    for (const chemin of c.tests) {
      const contenu = contexte.lireFichier(chemin);
      if (contenu === null) return refus('test-absent', `test introuvable : ${chemin} (CA-4).`);
      if (!contenu.includes(id)) {
        return refus(
          'test-muet',
          `${chemin} ne cite pas ${id} : rien ne relie ce test au défaut (CA-4).`,
        );
      }
    }
  }

  return null;
}

/**
 * Le registre entier : verdicts des constats, unicité, et état de la
 * condition de mise en production (`NFR-SEC-04`).
 */
export function examinerRegistre(registre, contexte) {
  const prestations = new Set((registre.prestations ?? []).map((p) => p.id));
  const refus = [];
  const vus = new Set();

  for (const prestation of registre.prestations ?? []) {
    if (!dateValide(prestation.debut) || (prestation.fin !== null && !dateValide(prestation.fin))) {
      refus.push({ regle: 'forme', message: `${prestation.id} — prestation sans dates valides.` });
    }
  }

  for (const constat of registre.constats ?? []) {
    if (vus.has(constat.id)) {
      refus.push({ regle: 'forme', message: `${constat.id} — identifiant en double.` });
      continue;
    }
    vus.add(constat.id);
    const verdict = verdictConstat(constat, { ...contexte, prestations });
    if (verdict) refus.push(verdict);
  }

  const terminees = (registre.prestations ?? []).filter((p) => p.fin !== null);
  return {
    refus,
    prestationsTerminees: terminees.length,
    /** La condition du plan de release : une prestation menée, rien de bloquant. */
    conditionProduction: terminees.length > 0 && refus.length === 0,
  };
}
