/**
 * Internationalisation (HRP-006).
 *
 * Le français est la seule locale active. La structure est néanmoins prévue
 * pour d'autres langues, dont l'arabe en écriture droite-à-gauche (R3) :
 * externaliser maintenant coûte peu, le faire après quarante écrans coûte un
 * sprint entier.
 */

export const LOCALES = ['fr'] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'fr';

/** Sens d'écriture par locale — `ar` passera à `rtl` en R3. */
export const LOCALE_DIRECTION: Record<Locale, 'ltr' | 'rtl'> = {
  fr: 'ltr',
};

/**
 * Fuseau de repli lorsque le site de l'employé n'est pas connu.
 *
 * Les horodatages sont **stockés en UTC** et affichés dans le fuseau du site
 * de l'employé (CA-4) — jamais dans celui du serveur, qui n'a aucun sens
 * métier et changera à la bascule vers l'hébergement (`HRP-138`).
 */
export const FALLBACK_TIME_ZONE = 'Africa/Tunis';

export const DEFAULT_CURRENCY = 'TND';

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}
