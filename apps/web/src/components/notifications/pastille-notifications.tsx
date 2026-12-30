'use client';

import type { NotificationsPage } from '@hrp/shared';
import { Bell } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { apiFetch } from '@/lib/api';

/** Rafraîchissement du compteur. Une minute : la spécification de `HRP-030`. */
export const INTERVALLE_RAFRAICHISSEMENT_MS = 60_000;

/**
 * Pastille de l'en-tête (HRP-030, CA-1).
 *
 * Interrogation périodique plutôt que connexion persistante : c'est le choix
 * assumé du ticket pour la R1. Une minute de retard sur une demande de congé
 * ne coûte rien, et un WebSocket par onglet ouvert coûterait, lui, tout le
 * temps.
 *
 * Un onglet **masqué n'interroge pas** : personne n'y lit le compteur, et un
 * onglet oublié empêcherait la base hébergée de s'endormir. Il se met à jour
 * dès qu'on y revient.
 *
 * Un échec est **silencieux** : une pastille est un confort, et afficher une
 * erreur dans l'en-tête de chaque écran parce que le réseau a hoqueté serait
 * pire que de ne rien afficher.
 */
export function PastilleNotifications(): React.JSX.Element {
  const t = useTranslations('notifications');
  const [nonLues, setNonLues] = React.useState(0);

  React.useEffect(() => {
    let actif = true;

    const relever = (): void => {
      apiFetch<NotificationsPage>('/notifications?pageSize=1')
        .then((page) => {
          if (actif) setNonLues(page.nonLues);
        })
        .catch(() => {
          // Silence voulu : voir l'en-tête du composant.
        });
    };

    relever();
    const releverSiVisible = (): void => {
      if (!document.hidden) relever();
    };
    const minuterie = setInterval(releverSiVisible, INTERVALLE_RAFRAICHISSEMENT_MS);
    document.addEventListener('visibilitychange', releverSiVisible);

    return () => {
      actif = false;
      clearInterval(minuterie);
      document.removeEventListener('visibilitychange', releverSiVisible);
    };
  }, []);

  return (
    <Link
      href="/notifications"
      aria-label={t('pastille', { total: nonLues })}
      className="hover:bg-muted relative inline-flex size-10 items-center justify-center rounded-lg"
    >
      <Bell aria-hidden="true" className="size-5" />
      {nonLues > 0 && (
        <span
          aria-hidden="true"
          className="bg-destructive text-destructive-foreground absolute -top-0.5 -right-0.5 min-w-4 rounded-full px-1 text-[0.625rem] leading-4 font-semibold"
        >
          {nonLues > 99 ? '99+' : nonLues}
        </span>
      )}
    </Link>
  );
}
