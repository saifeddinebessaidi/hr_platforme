import { spawn } from 'node:child_process';
import { REPO_ROOT } from './env-file.mjs';

/**
 * Lance plusieurs applications sous un seul processus parent et les arrête
 * toutes proprement (HRP-009, CA-2).
 *
 * Chaque enfant est **détaché dans son propre groupe de processus**. C'est le
 * point qui compte : `pnpm --filter … dev` lance lui-même `next` ou `nest`.
 * Tuer `pnpm` seul laisserait ces petits-enfants vivants, avec leurs ports
 * occupés. On signale donc le groupe entier (`kill(-pid)`).
 */

const COULEURS = { api: '\u001b[36m', web: '\u001b[35m', reset: '\u001b[0m' };

/** Délai laissé aux enfants pour se fermer avant d'y mettre fin de force. */
const GRACE_MS = 5000;

function prefixer(nom, flux, couleur) {
  let reste = '';
  flux.on('data', (morceau) => {
    const lignes = (reste + morceau.toString()).split('\n');
    reste = lignes.pop() ?? '';
    for (const ligne of lignes) {
      process.stdout.write(`${couleur}[${nom}]${COULEURS.reset} ${ligne}\n`);
    }
  });
}

/**
 * @param {{ nom: string, filtre: string, script: string }[]} definitions
 */
export function runAll(definitions) {
  const enfants = [];
  let arretEnCours = false;

  function signalerGroupe(enfant, signal) {
    if (enfant.exitCode !== null || enfant.signalCode !== null) return;
    try {
      // Négatif = tout le groupe de processus, pnpm et ses descendants.
      process.kill(-enfant.pid, signal);
    } catch {
      // Le groupe a déjà disparu : rien à faire.
    }
  }

  function arreter(code) {
    if (arretEnCours) return;
    arretEnCours = true;

    for (const enfant of enfants) signalerGroupe(enfant, 'SIGTERM');

    const minuteur = setTimeout(() => {
      for (const enfant of enfants) signalerGroupe(enfant, 'SIGKILL');
      process.exit(code);
    }, GRACE_MS);

    // Dès que tous les enfants ont rendu la main, on sort sans attendre le délai.
    const verifier = setInterval(() => {
      if (enfants.every((enfant) => enfant.exitCode !== null || enfant.signalCode !== null)) {
        clearTimeout(minuteur);
        clearInterval(verifier);
        process.exit(code);
      }
    }, 100);
  }

  for (const { nom, filtre, script } of definitions) {
    const enfant = spawn('pnpm', ['--filter', filtre, script], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      detached: true,
    });

    const couleur = COULEURS[nom] ?? '';
    prefixer(nom, enfant.stdout, couleur);
    prefixer(nom, enfant.stderr, couleur);

    enfant.on('exit', (code, signal) => {
      if (arretEnCours) return;
      process.stdout.write(`\n${couleur}[${nom}]${COULEURS.reset} arrêté (${signal ?? code})\n`);
      // Si l'un tombe, l'autre n'a plus de raison de tourner.
      arreter(code ?? 1);
    });

    enfants.push(enfant);
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => arreter(0));
  }

  return { arreter };
}
