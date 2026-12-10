import { getRequestConfig } from 'next-intl/server';
import { DEFAULT_LOCALE, FALLBACK_TIME_ZONE } from './config';

/**
 * Configuration next-intl par requête.
 *
 * `onError` et `getMessageFallback` rendent une clé manquante **visible** en
 * développement : un avertissement explicite plutôt qu'un texte vide (CA-3).
 */
export default getRequestConfig(async () => {
  const messages = (await import('../../messages/fr.json')).default;

  return {
    locale: DEFAULT_LOCALE,
    messages,
    timeZone: FALLBACK_TIME_ZONE,
    now: new Date(),
    onError(error) {
      if (process.env.NODE_ENV === 'production') return;
      console.warn(`[i18n] ${error.message}`);
    },
    getMessageFallback({ namespace, key }) {
      const path = [namespace, key].filter(Boolean).join('.');
      return process.env.NODE_ENV === 'production' ? path : `⚠ clé manquante : ${path}`;
    },
  };
});
