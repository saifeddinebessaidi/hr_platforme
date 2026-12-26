import { DEFAULT_CURRENCY, DEFAULT_LOCALE, FALLBACK_TIME_ZONE } from '@/i18n/config';

/**
 * Formatage aux conventions françaises (HRP-006, CA-2) : séparateur décimal
 * virgule, date `JJ/MM/AAAA`.
 *
 * Toutes les fonctions prennent un fuseau explicite. Il vient du site de
 * l'employé, jamais du serveur : un employé de Tunis et un employé de Paris
 * doivent voir la même journée de congé dans leur propre fuseau (CA-4).
 */

const NBSP_NARROW = '\u202f';

/** Normalise les espaces insécables produits par `Intl` selon l'environnement. */
function normaliseSpaces(value: string): string {
  return value.replace(/\u00a0/gu, NBSP_NARROW);
}

/** `JJ/MM/AAAA` */
export function formatDate(value: Date | string, timeZone: string = FALLBACK_TIME_ZONE): string {
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone,
  }).format(toDate(value));
}

/** `JJ/MM/AAAA HH:MM` */
export function formatDateTime(
  value: Date | string,
  timeZone: string = FALLBACK_TIME_ZONE,
): string {
  const formatted = new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  }).format(toDate(value));
  // `Intl` sépare date et heure par une virgule en français ; on préfère un espace.
  return normaliseSpaces(formatted.replace(', ', ' '));
}

/** Nombre aux conventions françaises : `1 234,5`. */
export function formatNumber(value: number, fractionDigits?: number): string {
  return normaliseSpaces(
    new Intl.NumberFormat(DEFAULT_LOCALE, {
      ...(fractionDigits === undefined
        ? {}
        : { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }),
    }).format(value),
  );
}

/**
 * Montant.
 *
 * `value` est une chaîne décimale exacte ou un nombre. Les montants venant de
 * l'API sont des décimaux exacts sérialisés en chaîne : les convertir en
 * flottant avant affichage réintroduirait l'erreur qu'on cherche à éviter.
 */
export function formatCurrency(
  value: number | string,
  currency: string = DEFAULT_CURRENCY,
): string {
  const amount = typeof value === 'string' ? Number(value) : value;
  return normaliseSpaces(
    new Intl.NumberFormat(DEFAULT_LOCALE, { style: 'currency', currency }).format(amount),
  );
}

/** Pourcentage à partir d'un entier de pondération (`30` → `30 %`). */
export function formatPercent(weight: number): string {
  return normaliseSpaces(
    new Intl.NumberFormat(DEFAULT_LOCALE, { style: 'percent', maximumFractionDigits: 2 }).format(
      weight / 100,
    ),
  );
}

function toDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError(`Date invalide : « ${String(value)} ».`);
  }
  return date;
}

/**
 * Une date telle que l'API la rend — `2026-12-21` ou horodatage — vers
 * `21/12/2026`. Une date civile est un **jour** et non un instant : elle est
 * réécrite sans passer par un fuseau, qui pourrait la décaler. Tout autre
 * texte ressort tel quel, une liste vide ou un « — » n'étant pas une erreur.
 */
export function dateFr(value: string | null | undefined): string {
  if (!value) return '';
  const civile = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (civile) return `${civile[3]}/${civile[2]}/${civile[1]}`;
  return /^\d{4}-\d{2}-\d{2}T/u.test(value) ? formatDate(value) : value;
}

/** `2026-12` → « décembre 2026 ». */
export function moisFr(mois: string): string {
  if (!/^\d{4}-\d{2}$/u.test(mois)) return mois;
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${mois}-01T00:00:00Z`));
}
