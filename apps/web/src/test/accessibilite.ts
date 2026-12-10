/**
 * Invariants d'accessibilité, vérifiés un par un (HRP-074, `NFR-ACC-01`).
 *
 * **`axe-core` n'est pas installable hors ligne.** `HRP-054` l'avait déjà
 * constaté et avait vérifié les invariants du motif `tree` à la main ; la
 * même contrainte vaut ici, et la même réponse : plutôt qu'un critère
 * d'acceptation laissé vide, les règles que `axe-core` aurait appliquées
 * sont écrites, nommées et éprouvées écran par écran.
 *
 * Ce n'est pas un audit — celui-là est `HRP-101`, et il branchera l'outil.
 * C'est un **filet** : il attrape les régressions qu'on introduit en
 * écrivant du JSX, qui sont la grande majorité de ce qu'`axe-core` signale
 * sur une application tenue.
 *
 * Chaque règle rend **ce qui est fautif**, pas un booléen : « violation
 * d'accessibilité détectée » ferait chercher laquelle sur un écran de
 * quarante éléments (`CA-7`, même exigence pour la performance).
 */

/** Une violation, nommée et située. */
export interface ViolationAccessibilite {
  regle: string;
  element: string;
}

/** Décrit un élément assez précisément pour qu'on le retrouve. */
function decrire(element: Element): string {
  const classes = element.className
    ? `.${String(element.className).trim().split(/\s+/).slice(0, 2).join('.')}`
    : '';
  const texte = (element.textContent ?? '').trim().slice(0, 40);
  return `<${element.tagName.toLowerCase()}${classes}>${texte ? ` « ${texte} »` : ''}`;
}

/**
 * Le nom accessible d'un élément, tel qu'une technologie d'assistance le lit.
 *
 * Les références — `aria-labelledby`, `label[for]` — se cherchent depuis la
 * **racine de l'arbre** et non depuis `ownerDocument` : un fragment détaché
 * appartient bien à un document, mais n'y est pas, et le chercher là
 * signalerait fautif tout ce qui n'est pas monté.
 */
function nomAccessible(element: Element): string {
  const aria = element.getAttribute('aria-label');
  if (aria && aria.trim() !== '') return aria.trim();

  const racine = element.getRootNode() as ParentNode & {
    getElementById?: (id: string) => Element | null;
  };

  const parId = element.getAttribute('aria-labelledby');
  if (parId) {
    const premier = parId.split(/\s+/)[0] ?? '';
    const cible =
      racine.getElementById?.(premier) ?? racine.querySelector(`[id="${premier}"]`) ?? null;
    if (cible?.textContent?.trim()) return cible.textContent.trim();
  }

  const id = element.getAttribute('id');
  if (id) {
    const etiquette = racine.querySelector(`label[for="${id}"]`);
    if (etiquette?.textContent?.trim()) return etiquette.textContent.trim();
  }

  if (element.closest('label')?.textContent?.trim()) return '(étiquette englobante)';
  const titre = element.getAttribute('title');
  if (titre && titre.trim() !== '') return titre.trim();

  return (element.textContent ?? '').trim();
}

/**
 * Passe les invariants sur un fragment rendu.
 *
 * Les règles retenues sont celles qu'on casse en écrivant du JSX, et que
 * `axe-core` classe en « serious » ou « critical » :
 *
 *  • **un contrôle sans nom** — un champ qu'un lecteur d'écran annonce
 *    « zone de saisie » ne se remplit pas ;
 *  • **un bouton ou un lien muet** — « bouton » n'est pas une action ;
 *  • **une image sans alternative** — `alt=""` est une réponse valide
 *    (décorative), son absence n'en est pas une ;
 *  • **un saut de niveau de titre** — la navigation par titres est le
 *    premier geste d'un lecteur d'écran sur une page inconnue ;
 *  • **un `tabindex` positif** — il réordonne le parcours au clavier
 *    autrement que l'ordre visuel, et personne ne tient les deux d'accord ;
 *  • **un identifiant en double** — `aria-labelledby` et `for` visent alors
 *    une cible au hasard.
 */
export function violationsAccessibilite(racine: ParentNode): ViolationAccessibilite[] {
  const violations: ViolationAccessibilite[] = [];
  const signaler = (regle: string, element: Element) =>
    violations.push({ regle, element: decrire(element) });

  for (const controle of racine.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
    if (nomAccessible(controle) === '') signaler('controle-sans-nom', controle);
  }

  for (const action of racine.querySelectorAll('button, a[href], [role="button"]')) {
    if (nomAccessible(action) === '') signaler('action-sans-nom', action);
  }

  for (const image of racine.querySelectorAll('img')) {
    if (!image.hasAttribute('alt')) signaler('image-sans-alternative', image);
  }

  for (const element of racine.querySelectorAll('[tabindex]')) {
    if (Number(element.getAttribute('tabindex')) > 0) signaler('tabindex-positif', element);
  }

  const identifiants = new Set<string>();
  for (const element of racine.querySelectorAll('[id]')) {
    const id = element.getAttribute('id') ?? '';
    if (identifiants.has(id)) signaler('identifiant-en-double', element);
    identifiants.add(id);
  }

  let precedent = 0;
  for (const titre of racine.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const niveau = Number(titre.tagName.slice(1));
    // Le premier titre rencontré donne le niveau de départ : un composant
    // rendu seul commence souvent en `h2`, et ce n'est pas une faute.
    if (precedent !== 0 && niveau > precedent + 1) signaler('saut-de-niveau-de-titre', titre);
    precedent = niveau;
  }

  return violations;
}

/** Échoue en **nommant** la règle et l'élément (`CA-6`, `CA-7`). */
export function attendreAucuneViolation(racine: ParentNode, ecran: string): void {
  const violations = violationsAccessibilite(racine);
  if (violations.length === 0) return;

  throw new Error(
    `${ecran} — ${String(violations.length)} violation(s) d'accessibilité :\n` +
      violations.map((v) => `  • ${v.regle} sur ${v.element}`).join('\n'),
  );
}
