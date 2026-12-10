'use client';

import { LogOut } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';

/**
 * Déconnexion (HRP-013, CA-4).
 *
 * La session est révoquée **côté serveur** : effacer le cookie ne suffirait
 * pas, un jeton recopié resterait valable. Le navigateur est ensuite renvoyé
 * vers la connexion par `replace`, pour que le retour arrière ne ramène pas
 * sur un écran authentifié.
 */
export function BoutonDeconnexion(): React.JSX.Element {
  const t = useTranslations('connexion');
  const router = useRouter();
  const [enCours, setEnCours] = React.useState(false);

  async function seDeconnecter(): Promise<void> {
    setEnCours(true);
    try {
      await apiFetch<void>('/auth/logout', { method: 'POST' });
    } catch {
      // Une déconnexion qui échoue ne doit pas laisser l'utilisateur dans
      // l'application : on le sort quand même, et la session expirera d'elle-
      // même (durée absolue de 12 h, `HRP-012`).
    } finally {
      router.replace('/connexion');
      router.refresh();
    }
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => void seDeconnecter()}
      disabled={enCours}
      aria-label={t('seDeconnecter')}
      title={t('seDeconnecter')}
    >
      <LogOut aria-hidden="true" />
    </Button>
  );
}
