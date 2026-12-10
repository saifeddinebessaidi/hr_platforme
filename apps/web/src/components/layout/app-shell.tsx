'use client';

import { Menu, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { BoutonDeconnexion } from '@/components/auth/bouton-deconnexion';
import { Breadcrumbs, type Crumb } from '@/components/layout/breadcrumbs';
import {
  FournisseurContexte,
  useContexteUtilisateur,
} from '@/components/layout/contexte-utilisateur';
import { MenuParametres } from '@/components/layout/menu-parametres';
import { SidebarNav } from '@/components/layout/sidebar';
import { PastilleNotifications } from '@/components/notifications/pastille-notifications';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface AppShellProps {
  breadcrumbs?: readonly Crumb[];
  children: React.ReactNode;
}

/**
 * Gabarit applicatif (HRP-005) : barre latérale, en-tête, zone de contenu.
 *
 * À largeur de téléphone, la barre latérale se replie derrière un bouton et
 * aucun défilement horizontal n'apparaît (CA-2).
 */
export function AppShell({ breadcrumbs = [], children }: AppShellProps): React.JSX.Element {
  const t = useTranslations();
  const [menuOuvert, setMenuOuvert] = React.useState(false);

  return (
    <FournisseurContexte>
      <div className="bg-background flex min-h-dvh">
        <a href="#contenu" className="skip-link">
          {t('navigation.accueil')}
        </a>

        {/* Voile du menu replié : un clic hors du menu le referme. Il est
            décoratif — la fermeture au clavier passe par le bouton. */}
        {menuOuvert ? (
          <div
            aria-hidden="true"
            className="bg-foreground/20 fixed inset-0 z-30 backdrop-blur-[2px] lg:hidden"
            onClick={() => setMenuOuvert(false)}
          />
        ) : null}

        <aside
          id="navigation-laterale"
          className={cn(
            'bg-sidebar border-border-soft w-64 shrink-0 flex-col border-r',
            'fixed inset-y-0 left-0 z-40 lg:sticky lg:top-0 lg:z-auto lg:flex lg:h-dvh',
            menuOuvert ? 'flex' : 'hidden lg:flex',
          )}
        >
          <div className="flex h-16 shrink-0 items-center gap-3 px-5">
            <span
              aria-hidden="true"
              className="from-primary to-chart-2 text-primary-foreground grid size-8 place-items-center rounded-lg bg-gradient-to-br text-sm font-bold shadow-sm"
            >
              {t('application.monogramme')}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{t('application.nom')}</span>
              <NomEntreprise />
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-6">
            <SidebarNav onNavigate={() => setMenuOuvert(false)} />
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="border-border-soft bg-background/80 sticky top-0 z-20 flex h-16 items-center gap-2 border-b px-4 backdrop-blur-md lg:px-8">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMenuOuvert((ouvert) => !ouvert)}
              aria-expanded={menuOuvert}
              aria-controls="navigation-laterale"
              aria-label={menuOuvert ? t('navigation.fermerMenu') : t('navigation.ouvrirMenu')}
            >
              {menuOuvert ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
            </Button>

            <span className="font-semibold lg:hidden">{t('application.nom')}</span>

            <div className="ml-auto flex items-center gap-1">
              <PastilleNotifications />
              <MenuParametres />
              <ThemeToggle />
              {/* Le menu de compte complet arrive avec HRP-024 ; seule la
                déconnexion est nécessaire au socle (HRP-013, CA-4). */}
              <BoutonDeconnexion />
            </div>
          </header>

          <main id="contenu" className="min-w-0 flex-1 px-4 py-6 lg:px-8 lg:py-8">
            <div className="mx-auto w-full max-w-[90rem]">
              {breadcrumbs.length > 0 ? (
                <div className="mb-4">
                  <Breadcrumbs items={breadcrumbs} />
                </div>
              ) : null}
              {children}
            </div>
          </main>
        </div>
      </div>
    </FournisseurContexte>
  );
}

/** Le nom de l'entreprise, sous la marque — rien tant que le contexte n'est pas là. */
function NomEntreprise(): React.JSX.Element | null {
  const { contexte } = useContexteUtilisateur();
  const nom = contexte?.entreprise?.nom;
  if (!nom) return null;
  return <span className="text-muted-foreground block truncate text-xs">{nom}</span>;
}
