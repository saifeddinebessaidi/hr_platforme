import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { ThemeToggle } from '@/components/theme/theme-toggle';

export interface CadreAuthProps {
  titre: string;
  description?: string | undefined;
  children: React.ReactNode;
}

/**
 * Cadre commun aux écrans publics d'authentification (HRP-013, HRP-014).
 *
 * Ni navigation latérale, ni compte utilisateur, ni rien qui suppose une
 * session : ces écrans s'adressent à quelqu'un qui, par définition, n'en a
 * pas. Seul le sélecteur de thème est conservé — il relève du confort de
 * lecture, pas de l'application.
 */
export async function CadreAuth({
  titre,
  description,
  children,
}: CadreAuthProps): Promise<React.JSX.Element> {
  const t = await getTranslations('connexion');

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 items-center justify-end px-4">
        <ThemeToggle />
      </header>

      <main
        id="contenu"
        className="flex flex-1 items-start justify-center px-4 pb-12 sm:items-center"
      >
        <div className="w-full max-w-sm space-y-6">
          <div className="space-y-1 text-center">
            <p className="text-muted-foreground text-sm">{t('application')}</p>
            <h1 className="text-2xl font-semibold">{titre}</h1>
            {description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
          </div>

          {children}
        </div>
      </main>
    </div>
  );
}
