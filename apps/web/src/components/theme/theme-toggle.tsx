'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import * as React from 'react';
import { Button } from '@/components/ui/button';

const ORDER = ['light', 'dark', 'system'] as const;

/**
 * Bascule de thème. Le libellé accessible nomme le thème **actuel** : la
 * couleur de l'icône ne suffit pas à le communiquer.
 */
export function ThemeToggle(): React.JSX.Element {
  const t = useTranslations('entete.theme');
  const { theme, setTheme } = useTheme();

  // Le thème n'est connu qu'une fois hydraté côté client ; rendre l'icône
  // avant provoquerait une divergence avec le HTML rendu côté serveur.
  const monte = React.useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false,
  );

  const courant = (theme ?? 'system') as (typeof ORDER)[number];
  const suivant = ORDER[(ORDER.indexOf(courant) + 1) % ORDER.length] ?? 'system';

  const Icone = courant === 'dark' ? Moon : courant === 'light' ? Sun : Monitor;
  const libelle =
    courant === 'dark' ? t('sombre') : courant === 'light' ? t('clair') : t('systeme');

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => setTheme(suivant)}
      aria-label={`${t('basculer')} — ${libelle}`}
      title={libelle}
    >
      {monte ? <Icone aria-hidden="true" /> : <span className="size-4" />}
    </Button>
  );
}
