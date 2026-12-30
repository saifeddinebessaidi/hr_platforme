import { assertTestDatabase } from '@hrp/shared';
import '../src/config/dotenv';

/**
 * Garde-fou de la suite de tests (HRP-002, CA-3 ; étendu par HRP-100).
 *
 * Il s'exécute avant tout test et **substitue** la base de tests à la base de
 * développement. Sans lui, une suite d'intégration effacerait le jeu de
 * démonstration à chaque exécution.
 *
 * `HRP-100` ajoute une substitution de plus, **après** celle-ci et jamais à sa
 * place : `DATABASE_URL_TEST` désigne désormais un **gabarit** dont chaque
 * travailleur reçoit une copie jetable. L'ordre compte — le garde-fou juge
 * l'URL déclarée, que personne ne contourne, puis on dérive d'elle le nom de
 * la copie. Dériver d'abord aurait laissé le garde-fou valider un nom qu'il
 * n'a pas vu écrit dans l'environnement.
 */
const gabarit = assertTestDatabase(process.env['DATABASE_URL'], process.env['DATABASE_URL_TEST']);

/**
 * La base de ce travailleur, quand la suite est passée par `globalSetup`.
 *
 * Hors de ce cadre — un fichier lancé à la main avec `--globalSetup` désactivé,
 * par exemple — on retombe sur le gabarit : c'est l'ancien comportement, et il
 * reste correct tant qu'une seule passe tourne.
 */
function baseDuTravailleur(url: string): string {
  const runId = process.env['HRP_TEST_RUN_ID'];
  if (runId === undefined) return url;

  const worker = process.env['JEST_WORKER_ID'] ?? '1';
  const parsee = new URL(url);
  parsee.pathname = `/hrp_test_run${runId}_w${worker}`;
  return parsee.toString();
}

process.env['DATABASE_URL'] = baseDuTravailleur(gabarit);
process.env['NODE_ENV'] = 'test';
// Les suites éprouvent la résolution par sous-domaine sur ce domaine (`HRP-013`).
process.env['DOMAINE_PLATEFORME'] = 'rh.exemple.tn';

// Les suites qui arment une minuterie le font en quittant `NODE_ENV=test` : sans
// ceci, l'interrupteur des tâches de fond, éteint par défaut, les ferait taire.
process.env['TACHES_DE_FOND'] = 'oui';
