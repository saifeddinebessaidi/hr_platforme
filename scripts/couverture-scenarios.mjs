#!/usr/bin/env node
/**
 * Correspondance entre la documentation produit et la suite de tests
 * (`HRP-100`, `CA-2`, `CA-3`).
 *
 * La documentation déclare trente scénarios `TST-*` et dix-huit critères
 * `CA-XXX-NN`. Le ticket demande que chacun soit associé à au moins un test
 * automatisé, et que la correspondance soit **explicite et vérifiable** — donc
 * ni une relecture, ni une liste tenue à la main dans un tableur qui se périme
 * au premier renommage.
 *
 * Trois décisions portent ce script.
 *
 * **La source est la documentation, jamais une liste recopiée.** Les
 * identifiants sont extraits d'`index.html` à chaque passage : un scénario
 * ajouté demain apparaît ici sans que personne l'inscrive, et c'est la même
 * raison qui fait lire le catalogue de permissions plutôt que son miroir en
 * base (`HRP-098`).
 *
 * **La preuve est la citation de l'identifiant dans un fichier de test.** Pas
 * une annotation d'un format inventé pour l'occasion, que Jest et Vitest
 * ignoreraient tous deux : le nom du test, ou le commentaire qui l'introduit,
 * portent déjà `TST-014` ou `CA-EVA-02` partout dans la suite. Le contrôle
 * formalise un usage au lieu d'en imposer un second.
 *
 * **Ce qui n'est pas encore construit est *déclaré*, jamais toléré en
 * silence.** Six scénarios et trois critères portent sur les postes (`EP-07`)
 * et les primes (`EP-08`), que le backlog n'a pas encore livrés. Les passer
 * sous silence rendrait le contrôle vert et faux ; les compter en échec
 * rendrait `verify` rouge en permanence, c'est-à-dire ignoré. Ils sont donc
 * inscrits dans `DIFFERES` **avec le ticket qui les couvrira**, et le contrôle
 * échoue dès que ce ticket passe à `Terminé` sans que le test existe — le
 * report ne peut pas s'oublier lui-même.
 *
 * Usage :
 *   node scripts/couverture-scenarios.mjs            # rapport + code de sortie
 *   node scripts/couverture-scenarios.mjs --json     # pour un autre outil
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { REPO_ROOT } from './lib/env-file.mjs';

const DOC = join(REPO_ROOT, 'index.html');
const BACKLOG = join(REPO_ROOT, 'docs', 'backlog');
const RACINES_TESTS = [join(REPO_ROOT, 'apps'), join(REPO_ROOT, 'packages')];
const EXTENSIONS = /\.(test|spec)\.(ts|tsx)$/;
const IGNORES = new Set(['node_modules', 'dist', '.next', 'coverage', 'generated']);

const MOTIF_TST = /TST-\d{3}/g;
const MOTIF_CA = /CA-[A-Z]{3}-\d{2}/g;

/**
 * Les identifiants qu'aucun test ne peut couvrir **aujourd'hui**, et pourquoi.
 *
 * Chaque entrée nomme le ticket qui lèvera le report. Le contrôle lit le
 * `statut:` de ce ticket : tant qu'il n'est pas `Terminé`, l'identifiant est
 * reporté ; dès qu'il l'est, il redevient exigible. C'est ce qui distingue une
 * dette déclarée d'une dette oubliée.
 */
const DIFFERES = {
  'TST-022': 'HRP-118',
  'TST-023': 'HRP-120',
  'TST-024': 'HRP-121',
  'TST-025': 'HRP-122',
  'CA-PRI-01': 'HRP-120',
  'CA-PRI-02': 'HRP-121',
};

const DONE = 'Terminé';

/** Les identifiants déclarés par la documentation produit. */
async function identifiantsDeclares() {
  const doc = await readFile(DOC, 'utf8');
  const tst = [...new Set(doc.match(MOTIF_TST) ?? [])].sort();
  const ca = [...new Set(doc.match(MOTIF_CA) ?? [])].sort();

  if (tst.length === 0 || ca.length === 0) {
    throw new Error(
      'Aucun identifiant TST-* ou CA-* trouvé dans index.html : le motif a-t-il changé ?',
    );
  }
  return { tst, ca };
}

/** Tous les fichiers de test du dépôt, dépendances exclues. */
async function fichiersDeTest(racine) {
  const trouves = [];
  const entrees = await readdir(racine, { withFileTypes: true }).catch(() => []);

  for (const entree of entrees) {
    if (entree.name.startsWith('.') || IGNORES.has(entree.name)) continue;
    const chemin = join(racine, entree.name);
    if (entree.isDirectory()) trouves.push(...(await fichiersDeTest(chemin)));
    else if (EXTENSIONS.test(entree.name)) trouves.push(chemin);
  }
  return trouves;
}

/**
 * Pour chaque identifiant, les fichiers de test qui le citent.
 *
 * On indexe dans ce sens — identifiant → fichiers — et non l'inverse : la
 * question posée est « qu'est-ce qui n'est couvert par rien ? », et c'est elle
 * que le rapport doit pouvoir répondre sans recomposer quoi que ce soit.
 */
async function citations(identifiants) {
  const index = new Map(identifiants.map((id) => [id, []]));
  const fichiers = (await Promise.all(RACINES_TESTS.map(fichiersDeTest))).flat();

  for (const fichier of fichiers) {
    const contenu = await readFile(fichier, 'utf8');
    for (const id of identifiants) {
      if (contenu.includes(id)) index.get(id).push(relative(REPO_ROOT, fichier));
    }
  }
  return index;
}

/** Le statut des tickets cités par `DIFFERES`, lu dans le backlog. */
async function statutsDesTickets() {
  const statuts = new Map();
  const dirs = (await readdir(BACKLOG, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && d.name.startsWith('EP-'))
    .map((d) => d.name);

  for (const dir of dirs) {
    const fichiers = (await readdir(join(BACKLOG, dir))).filter((f) => /^HRP-\d+\.md$/.test(f));
    for (const fichier of fichiers) {
      const brut = await readFile(join(BACKLOG, dir, fichier), 'utf8');
      const id = brut.match(/^id:\s*(HRP-\d+)\s*$/m)?.[1];
      const statut = brut.match(/^statut:\s*(.+?)\s*$/m)?.[1];
      if (id && statut) statuts.set(id, statut);
    }
  }
  return statuts;
}

/**
 * Classe chaque identifiant : couvert, reporté, ou manquant.
 *
 * Un identifiant reporté **dont le ticket est terminé** bascule en manquant :
 * c'est tout l'intérêt de déclarer le report plutôt que de l'omettre.
 */
function classer(identifiants, index, statuts) {
  const couverts = [];
  const reportes = [];
  const manquants = [];

  for (const id of identifiants) {
    const fichiers = index.get(id) ?? [];
    if (fichiers.length > 0) {
      couverts.push({ id, fichiers });
      continue;
    }

    const ticket = DIFFERES[id];
    if (ticket === undefined) {
      manquants.push({ id, raison: 'aucun test ne cite cet identifiant' });
    } else if (statuts.get(ticket) === DONE) {
      manquants.push({ id, raison: `reporté à ${ticket}, qui est terminé` });
    } else {
      reportes.push({ id, ticket, statut: statuts.get(ticket) ?? 'ticket introuvable' });
    }
  }
  return { couverts, reportes, manquants };
}

function section(titre, lignes) {
  console.log(`\n\u001b[1m${titre}\u001b[0m`);
  if (lignes.length === 0) console.log('  (aucun)');
  else for (const ligne of lignes) console.log(`  ${ligne}`);
}

async function main() {
  const json = process.argv.includes('--json');
  const { tst, ca } = await identifiantsDeclares();
  const tous = [...tst, ...ca];

  const [index, statuts] = await Promise.all([citations(tous), statutsDesTickets()]);
  const resultat = classer(tous, index, statuts);

  if (json) {
    console.log(JSON.stringify(resultat, null, 2));
  } else {
    console.log(
      `Documentation : ${tst.length} scénarios TST-*, ${ca.length} critères CA-* ` +
        `— ${resultat.couverts.length} couverts, ${resultat.reportes.length} reportés, ` +
        `${resultat.manquants.length} manquants.`,
    );
    section(
      'Reportés — déclarés, avec le ticket qui les couvrira',
      resultat.reportes.map((r) => `${r.id} → ${r.ticket} (${r.statut})`),
    );
    section(
      'Manquants — aucun test ne les cite',
      resultat.manquants.map((m) => `${m.id} : ${m.raison}`),
    );
  }

  if (resultat.manquants.length > 0) {
    console.error(
      `\n✖ ${resultat.manquants.length} identifiant(s) sans test. ` +
        "Citer l'identifiant dans le nom du test ou son commentaire, " +
        'ou le déclarer dans DIFFERES avec le ticket qui le couvrira.',
    );
    process.exit(1);
  }
  console.log('\n✓ Chaque scénario et chaque critère de la documentation est couvert ou déclaré.');
}

await main();
