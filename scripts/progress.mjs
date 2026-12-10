#!/usr/bin/env node
/**
 * Génère docs/PROGRESS.html à partir des en-têtes YAML des tickets du backlog.
 *
 *   node scripts/progress.mjs            # écrit docs/PROGRESS.html
 *   node scripts/progress.mjs --check    # échoue si le fichier n'est pas à jour (CI)
 *
 * Source de vérité : le champ `statut:` de chaque ticket docs/backlog/EP-*\/HRP-*.md.
 * Ce fichier est généré — ne pas l'éditer à la main.
 *
 * Page autonome : aucun script, aucune ressource externe, thème clair et sombre.
 * Elle s'ouvre directement dans un navigateur depuis le disque et s'imprime.
 */

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BACKLOG = join(ROOT, 'docs', 'backlog');
const OUTPUT = join(ROOT, 'docs', 'PROGRESS.html');

/** Jours ouvrés par sprint (2 semaines). */
const SPRINT_DAYS = 10;
/** Jours ouvrés par mois. */
const DAYS_PER_MONTH = 21;

/**
 * Scénarios de vélocité, en points par jour ouvré.
 * - `solo`   : hypothèse d'origine du backlog (16 pts / sprint de 10 jours).
 * - `claude` : développement assisté par Claude Code. Le code s'écrit vite, mais
 *              la relecture, la validation des CA, les tests manuels, l'accessibilité
 *              et les décisions produit ne se compressent pas — d'où ×2 et non ×3.
 * - `haut`   : borne haute, tickets très majoritairement de la génération de code.
 * Ces trois valeurs sont des hypothèses tant que `jours_reels` n'est pas renseigné.
 */
const SCENARIOS = [
  { key: 'solo', label: 'Solo sans IA', velocity: 1.6 },
  { key: 'claude', label: 'Avec Claude (référence)', velocity: 3.2 },
  { key: 'haut', label: 'Avec Claude (borne haute)', velocity: 4.8 },
];

const PHASES = [
  { epic: 'EP-00', phase: 0, label: 'Socle technique', release: '—' },
  { epic: 'EP-01', phase: 1, label: 'Plateforme', release: 'R1' },
  { epic: 'EP-02', phase: 2, label: 'Employés', release: 'R1' },
  { epic: 'EP-03', phase: 3, label: 'Congés', release: 'R1' },
  { epic: 'EP-04', phase: 4, label: 'Mon espace', release: 'R1' },
  { epic: 'EP-05', phase: 5, label: 'Performance', release: 'R1' },
  { epic: 'EP-06', phase: 6, label: 'Rapports', release: 'R1' },
  { epic: 'EP-07', phase: 7, label: 'Postes', release: 'R2' },
  { epic: 'EP-08', phase: 8, label: 'Primes', release: 'R2' },
  { epic: 'EP-09', phase: 9, label: 'Intelligence', release: 'R3' },
];

const DONE = 'Terminé';
const STATUSES = ['À faire', 'En cours', 'En revue', DONE];
const BADGE = { 'À faire': '·', 'En cours': '◐', 'En revue': '◕', [DONE]: '●' };

/** Parse l'en-tête YAML plat d'un ticket (pas de dépendance yaml). */
function parseFrontmatter(raw, file) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) throw new Error(`En-tête YAML absent ou malformé : ${file}`);
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, rawValue] = kv;
    const value = rawValue.trim();
    if (value.startsWith('[')) {
      data[key] = value
        .slice(1, -1)
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
    } else {
      data[key] = value;
    }
  }
  return data;
}

async function loadTickets() {
  const dirs = (await readdir(BACKLOG, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && d.name.startsWith('EP-'))
    .map((d) => d.name)
    .sort();

  const tickets = [];
  for (const dir of dirs) {
    const files = (await readdir(join(BACKLOG, dir))).filter((f) => /^HRP-\d+\.md$/.test(f)).sort();
    for (const file of files) {
      const path = join(BACKLOG, dir, file);
      const data = parseFrontmatter(await readFile(path, 'utf8'), `${dir}/${file}`);
      const points = Number(data.points);
      if (!Number.isFinite(points)) throw new Error(`points illisible : ${dir}/${file}`);
      if (!STATUSES.includes(data.statut))
        throw new Error(
          `statut inconnu "${data.statut}" : ${dir}/${file} (attendu : ${STATUSES.join(' | ')})`,
        );
      tickets.push({
        id: data.id,
        titre: data.titre ?? '',
        epic: data.epique,
        sprint: data.sprint,
        points,
        priorite: data.priorite ?? '',
        statut: data.statut,
        dependsOn: data.depend_de ?? [],
        // Optionnel : jours ouvrés réellement consommés, à renseigner à la clôture
        // du ticket. Dès qu'il y en a, la vélocité observée remplace les hypothèses.
        joursReels: data.jours_reels ? Number(data.jours_reels) : null,
        file: `docs/backlog/${dir}/${file}`,
      });
    }
  }
  return tickets;
}

const sum = (arr, fn) => arr.reduce((acc, item) => acc + fn(item), 0);
const sprintNumber = (s) => Number(String(s).replace(/^S/, ''));
const pct = (done, total) => (total === 0 ? 0 : (done / total) * 100);
const fmt1 = (n) => n.toFixed(1).replace('.', ',');
const days = (points, velocity) => Math.ceil(points / velocity);
const months = (d) => fmt1(d / DAYS_PER_MONTH);

/** Échappe le texte issu des tickets : un titre peut contenir `<` ou `&`. */
function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Barre de progression.
 *
 * `role="img"` plutôt qu'une simple décoration : le pourcentage est porté par
 * `aria-label`, de sorte qu'un lecteur d'écran annonce la valeur et non la
 * suite de blocs. La couleur n'est jamais seule porteuse d'information — le
 * chiffre est toujours affiché à côté.
 */
function bar(ratio, variant = '') {
  const value = Math.max(0, Math.min(100, ratio));
  return (
    `<span class="bar ${variant}" role="img" aria-label="${fmt1(value)} %">` +
    `<span class="bar-fill" style="width:${value.toFixed(2)}%"></span></span>`
  );
}

/** Tableau HTML : `cols` décrit l'alignement (`l` à gauche, `r` à droite). */
function table(cols, headers, rows) {
  const th = headers.map((h, i) => `<th class="${cols[i] === 'r' ? 'r' : ''}">${h}</th>`).join('');
  const body = rows
    .map(
      (cells) =>
        '<tr>' +
        cells.map((c, i) => `<td class="${cols[i] === 'r' ? 'r' : ''}">${c}</td>`).join('') +
        '</tr>',
    )
    .join('\n');
  return `<table><thead><tr>${th}</tr></thead><tbody>\n${body}\n</tbody></table>`;
}

function stats(tickets) {
  const donePoints = sum(
    tickets.filter((t) => t.statut === DONE),
    (t) => t.points,
  );
  const totalPoints = sum(tickets, (t) => t.points);
  return {
    tickets: tickets.length,
    doneTickets: tickets.filter((t) => t.statut === DONE).length,
    points: totalPoints,
    donePoints,
    remainingPoints: totalPoints - donePoints,
    pct: pct(donePoints, totalPoints),
  };
}

const STYLE = `
:root {
  --bg: #ffffff;
  --fg: #18181b;
  --muted: #52525b;
  --surface: #fafafa;
  --border: #d4d4d8;
  --accent: #1d4ed8;
  --done: #15803d;
  --track: #e4e4e7;
  --radius: 8px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #09090b;
    --fg: #fafafa;
    --muted: #a1a1aa;
    --surface: #141417;
    --border: #3f3f46;
    --accent: #93c5fd;
    --done: #86efac;
    --track: #27272a;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0 auto;
  padding: 2rem 1rem 4rem;
  max-width: 68rem;
  background: var(--bg);
  color: var(--fg);
  font: 16px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
h1 { font-size: 1.6rem; margin: 0 0 .25rem; }
h2 { font-size: 1.2rem; margin: 2.5rem 0 .75rem; padding-bottom: .3rem; border-bottom: 1px solid var(--border); }
h3 { font-size: 1rem; margin: 1.75rem 0 .5rem; }
a { color: var(--accent); text-underline-offset: 3px; }
a:hover { text-decoration: none; }
.sub { color: var(--muted); font-size: .875rem; margin: 0 0 2rem; }
.note { color: var(--muted); font-size: .875rem; }
code { background: var(--surface); border: 1px solid var(--border); border-radius: 4px; padding: .05em .35em; font-size: .85em; }

.hero { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 1.25rem; }
.hero-pct { font-size: 2.5rem; font-weight: 700; line-height: 1; }
.hero-pct small { font-size: 1rem; font-weight: 400; color: var(--muted); margin-left: .5rem; }

.bar { display: inline-block; width: 100%; height: .6rem; background: var(--track); border-radius: 999px; overflow: hidden; vertical-align: middle; }
.bar-fill { display: block; height: 100%; background: var(--accent); }
.bar.done .bar-fill { background: var(--done); }
.bar.sm { width: 5.5rem; height: .45rem; }

.grid { display: grid; gap: .75rem; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); margin-top: 1.25rem; }
.card { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); padding: .75rem .9rem; }
.card dt { color: var(--muted); font-size: .8rem; margin: 0; }
.card dd { margin: .15rem 0 0; font-size: 1.25rem; font-weight: 600; }

.wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: .9rem; }
th, td { padding: .5rem .6rem; text-align: left; border-bottom: 1px solid var(--border); vertical-align: middle; }
th { font-weight: 600; background: var(--surface); white-space: nowrap; }
td.r, th.r { text-align: right; font-variant-numeric: tabular-nums; }
tbody tr:last-child td { border-bottom: 0; }
tr.total td { font-weight: 700; background: var(--surface); }
tr.ref td { font-weight: 700; }

.badge { display: inline-block; min-width: 1.1em; text-align: center; }
.s-todo { color: var(--muted); }
.s-doing, .s-review { color: var(--accent); }
.s-done { color: var(--done); }

details { border: 1px solid var(--border); border-radius: var(--radius); margin-bottom: .6rem; background: var(--surface); }
summary { cursor: pointer; padding: .7rem .9rem; font-weight: 600; }
summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
details > .wrap { background: var(--bg); border-top: 1px solid var(--border); border-radius: 0 0 var(--radius) var(--radius); }

@media print {
  body { max-width: none; }
  details { break-inside: avoid; }
  details[open] summary { list-style: none; }
}
`;

/** Classe CSS et libellé du statut. La couleur n'est jamais seule : le badge et le mot l'accompagnent. */
const STATUS_CLASS = {
  'À faire': 's-todo',
  'En cours': 's-doing',
  'En revue': 's-review',
  [DONE]: 's-done',
};

function render(tickets) {
  const today = new Date().toISOString().slice(0, 10);
  const global = stats(tickets);
  const measured = tickets.filter((t) => t.statut === DONE && t.joursReels !== null);
  const measuredDays = sum(measured, (t) => t.joursReels);
  const observedVelocity = measuredDays > 0 ? sum(measured, (t) => t.points) / measuredDays : null;

  const scenarios = [...SCENARIOS];
  if (observedVelocity) {
    scenarios.push({
      key: 'observe',
      label: `Vélocité observée (${measured.length} tickets)`,
      velocity: observedVelocity,
      observed: true,
    });
  }

  const refVelocity = observedVelocity ?? SCENARIOS.find((s) => s.key === 'claude').velocity;
  const out = [];
  const p = (s = '') => out.push(s);

  p('<!doctype html>');
  p('<html lang="fr">');
  p('<head>');
  p('<meta charset="utf-8">');
  p('<meta name="viewport" content="width=device-width, initial-scale=1">');
  p('<title>Avancement — Plateforme RH</title>');
  p(`<style>${STYLE}</style>`);
  p('</head>');
  p('<body>');

  p('<h1>Avancement — Plateforme RH &amp; Talent Intelligence</h1>');
  p(
    `<p class="sub">Page générée par <code>pnpm progress</code> le ${today}. ` +
      'Ne pas éditer à la main : la source de vérité est le champ <code>statut:</code> ' +
      'de chaque ticket du <a href="backlog/README.md">backlog</a>.</p>',
  );

  // ---- Avancement global -------------------------------------------------
  p('<h2>Avancement global</h2>');
  p('<section class="hero">');
  p(
    `<p class="hero-pct">${fmt1(global.pct)} %<small>${global.donePoints} / ${global.points} points livrés</small></p>`,
  );
  p(bar(global.pct, 'done'));
  p('<dl class="grid">');
  p(
    `<div class="card"><dt>Tickets terminés</dt><dd>${global.doneTickets} / ${global.tickets}</dd></div>`,
  );
  p(`<div class="card"><dt>Points restants</dt><dd>${global.remainingPoints}</dd></div>`);
  for (const status of STATUSES) {
    const s = tickets.filter((t) => t.statut === status);
    p(
      `<div class="card"><dt><span class="badge ${STATUS_CLASS[status]}">${BADGE[status]}</span> ${status}</dt>` +
        `<dd>${s.length} <small>· ${sum(s, (t) => t.points)} pts</small></dd></div>`,
    );
  }
  p('</dl>');
  p('</section>');

  // ---- Estimation globale ------------------------------------------------
  p('<h2>Estimation</h2>');
  p(
    `<p>Reste <strong>${global.remainingPoints} points</strong>. Jours ouvrés nécessaires selon la ` +
      `vélocité retenue (1 mois = ${DAYS_PER_MONTH} jours ouvrés, 1 sprint = ${SPRINT_DAYS} jours).</p>`,
  );
  p('<div class="wrap">');
  p(
    table(
      ['l', 'r', 'r', 'r', 'r'],
      ['Scénario', 'Pts/jour', 'Jours restants', 'Mois', 'Sprints'],
      scenarios.map((s) => {
        const d = days(global.remainingPoints, s.velocity);
        return [
          s.observed ? `<strong>${esc(s.label)}</strong>` : esc(s.label),
          fmt1(s.velocity),
          d,
          months(d),
          fmt1(d / SPRINT_DAYS),
        ];
      }),
    ),
  );
  p('</div>');

  if (observedVelocity) {
    p(
      `<p><strong>Vélocité observée : ${fmt1(observedVelocity)} pts/jour</strong> sur ` +
        `${measured.length} tickets (${sum(measured, (t) => t.points)} pts en ${fmt1(measuredDays)} jours). ` +
        'Cette ligne prime sur les hypothèses ci-dessus.</p>',
    );
  } else {
    p(
      '<p class="note"><em>Aucune mesure réelle pour l’instant : les trois scénarios sont des ' +
        'hypothèses.</em> Renseigner <code>jours_reels:</code> dans l’en-tête d’un ticket à sa ' +
        'clôture ajoute ici une ligne « vélocité observée » calculée, qui remplace ces hypothèses.</p>',
    );
  }
  p(
    '<p class="note">Ces durées comptent le temps de travail effectif : ni congés, ni maintenance, ' +
      'ni reprise après recette. Prévoir <strong>+15 à 20 %</strong> pour obtenir un délai ' +
      'calendaire tenable.</p>',
  );

  // ---- Jalons de release -------------------------------------------------
  p('<h3>Par release</h3>');
  const lignesRelease = [];
  let cumulative = 0;
  // Le socle (EP-00) n'est rattaché à aucune release mais conditionne R1.
  const socleRemaining = stats(tickets.filter((t) => t.epic === 'EP-00')).remainingPoints;
  cumulative += days(socleRemaining, refVelocity);
  lignesRelease.push([
    '— (socle)',
    '0',
    socleRemaining,
    days(socleRemaining, refVelocity),
    cumulative,
    months(cumulative),
  ]);
  for (const release of ['R1', 'R2', 'R3']) {
    const epics = PHASES.filter((ph) => ph.release === release);
    const inRelease = tickets.filter((t) => epics.some((e) => e.epic === t.epic));
    const remaining = stats(inRelease).remainingPoints;
    const d = days(remaining, refVelocity);
    cumulative += d;
    lignesRelease.push([
      `<strong>${release}</strong>`,
      epics.map((e) => e.phase).join(', '),
      remaining,
      d,
      cumulative,
      months(cumulative),
    ]);
  }
  p('<div class="wrap">');
  p(
    table(
      ['l', 'l', 'r', 'r', 'r', 'r'],
      ['Release', 'Phases', 'Pts restants', 'Jours restants', 'Cumul', 'Mois (cumul)'],
      lignesRelease,
    ),
  );
  p('</div>');
  p(
    `<p class="note">Cumul calculé à <strong>${fmt1(refVelocity)} pts/jour</strong>` +
      `${observedVelocity ? ' (vélocité observée)' : ' (scénario « Avec Claude », non vérifié)'}.</p>`,
  );

  // ---- Par phase ---------------------------------------------------------
  p('<h2>Par phase</h2>');
  const lignesPhase = PHASES.map((ph) => {
    const s = stats(tickets.filter((x) => x.epic === ph.epic));
    return [
      ph.phase,
      `<a href="backlog/${ph.epic}-${slug(ph)}/">${ph.epic} · ${esc(ph.label)}</a>`,
      ph.release,
      `${s.doneTickets}/${s.tickets}`,
      s.points,
      s.donePoints,
      `${bar(s.pct, 'sm done')} ${Math.round(s.pct)} %`,
      days(s.remainingPoints, refVelocity),
    ];
  });
  p('<div class="wrap">');
  p(
    table(
      ['r', 'l', 'l', 'r', 'r', 'r', 'l', 'r'],
      ['Phase', 'Épique', 'Rel.', 'Tickets', 'Pts', 'Livrés', 'Avancement', 'Jours restants'],
      lignesPhase,
    ).replace(
      '</tbody>',
      `<tr class="total"><td class="r"></td><td>Total</td><td></td>` +
        `<td class="r">${global.doneTickets}/${global.tickets}</td>` +
        `<td class="r">${global.points}</td><td class="r">${global.donePoints}</td>` +
        `<td>${bar(global.pct, 'sm done')} ${Math.round(global.pct)} %</td>` +
        `<td class="r">${days(global.remainingPoints, refVelocity)}</td></tr>\n</tbody>`,
    ),
  );
  p('</div>');

  // ---- Par sprint --------------------------------------------------------
  p('<h2>Par sprint</h2>');
  const sprints = [...new Set(tickets.map((t) => t.sprint))].sort(
    (a, b) => sprintNumber(a) - sprintNumber(b),
  );
  p('<div class="wrap">');
  p(
    table(
      ['l', 'r', 'r', 'r', 'l'],
      ['Sprint', 'Tickets', 'Pts', 'Livrés', 'État'],
      sprints.map((sprint) => {
        const s = stats(tickets.filter((x) => x.sprint === sprint));
        const etat =
          s.donePoints === s.points
            ? '<span class="s-done">● terminé</span>'
            : s.donePoints > 0
              ? '<span class="s-doing">◐ en cours</span>'
              : '<span class="s-todo">· à faire</span>';
        return [sprint, s.tickets, s.points, s.donePoints, etat];
      }),
    ),
  );
  p('</div>');

  // ---- Détail des tickets ------------------------------------------------
  p('<h2>Tickets</h2>');
  p(
    `<p class="note">Légende : ${STATUSES.map(
      (s) => `<span class="badge ${STATUS_CLASS[s]}">${BADGE[s]}</span> ${s}`,
    ).join(' · ')}</p>`,
  );
  for (const ph of PHASES) {
    const t = tickets.filter((x) => x.epic === ph.epic);
    const s = stats(t);
    p(`<details${s.donePoints > 0 && s.donePoints < s.points ? ' open' : ''}>`);
    p(
      `<summary>Phase ${ph.phase} · ${esc(ph.label)} — ${s.doneTickets}/${s.tickets} tickets, ` +
        `${s.donePoints}/${s.points} pts</summary>`,
    );
    p('<div class="wrap">');
    p(
      table(
        ['l', 'l', 'l', 'l', 'r', 'l', 'l'],
        ['', 'Ticket', 'Titre', 'Sprint', 'Pts', 'Statut', 'Dépend de'],
        t.map((x) => [
          `<span class="badge ${STATUS_CLASS[x.statut]}">${BADGE[x.statut]}</span>`,
          `<a href="${esc(x.file.replace('docs/', ''))}">${esc(x.id)}</a>`,
          esc(x.titre),
          esc(x.sprint),
          x.points,
          `<span class="${STATUS_CLASS[x.statut]}">${x.statut}</span>`,
          esc(x.dependsOn.join(', ')) || '—',
        ]),
      ),
    );
    p('</div>');
    p('</details>');
  }

  p('<h2>Comment tenir cette page à jour</h2>');
  p('<ol>');
  p(
    '<li>À la clôture d’un ticket : passer <code>statut:</code> à <code>Terminé</code> dans son ' +
      'en-tête et, si possible, ajouter <code>jours_reels: &lt;n&gt;</code> (jours ouvrés réellement consommés).</li>',
  );
  p('<li>Lancer <code>pnpm progress</code>.</li>');
  p(
    '<li><code>pnpm progress --check</code> échoue si cette page est en retard sur les tickets.</li>',
  );
  p('</ol>');

  p('</body>');
  p('</html>');

  return out.join('\n') + '\n';
}

function slug(ph) {
  return {
    'EP-00': 'socle',
    'EP-01': 'plateforme',
    'EP-02': 'employes',
    'EP-03': 'conges',
    'EP-04': 'mon-espace',
    'EP-05': 'performance',
    'EP-06': 'rapports',
    'EP-07': 'postes',
    'EP-08': 'primes',
    'EP-09': 'intelligence',
  }[ph.epic];
}

async function main() {
  const check = process.argv.includes('--check');
  const tickets = await loadTickets();
  const content = render(tickets);

  if (check) {
    const current = await readFile(OUTPUT, 'utf8').catch(() => null);
    // La date de génération change à chaque exécution : on la neutralise avant comparaison.
    const strip = (s) => s.replace(/le \d{4}-\d{2}-\d{2}\./, 'le &lt;date&gt;.');
    if (current === null || strip(current) !== strip(content)) {
      console.error("docs/PROGRESS.html n'est pas à jour. Lancer : pnpm progress");
      process.exit(1);
    }
    console.log('docs/PROGRESS.html est à jour.');
    return;
  }

  await writeFile(OUTPUT, content, 'utf8');
  const g = stats(tickets);
  console.log(
    `docs/PROGRESS.html écrit — ${g.doneTickets}/${g.tickets} tickets, ` +
      `${g.donePoints}/${g.points} pts (${fmt1(g.pct)} %).`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
