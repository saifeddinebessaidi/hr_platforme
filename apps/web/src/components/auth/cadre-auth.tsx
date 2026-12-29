import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { Logo } from '@/components/common/logo';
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
  const tApplication = await getTranslations('application');

  return (
    <div className="flex min-h-dvh">
      {/* Les slogans sont en anglais, tels que la marque les écrit. */}
      <aside className="from-primary to-chart-2 text-primary-foreground hidden w-1/2 flex-col justify-between bg-gradient-to-br p-12 lg:flex">
        <p className="flex items-center gap-3 font-semibold">
          <span className="grid h-12 place-items-center rounded-lg bg-white px-2 text-slate-900">
            <Logo className="h-8 w-auto" />
          </span>
          {tApplication('nom')}
        </p>
        <div lang="en" className="space-y-3">
          <p className="text-4xl leading-tight font-semibold tracking-tight text-balance">
            {tApplication('slogan')}
          </p>
          <p className="text-xl">{tApplication('sousSlogan')}</p>
        </div>
        <span aria-hidden="true" />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-end px-4">
          <ThemeToggle />
        </header>

        <main
          id="contenu"
          className="flex flex-1 items-start justify-center px-4 pb-12 sm:items-center"
        >
          <div className="w-full max-w-sm space-y-6">
            <div className="space-y-1 text-center">
              <Logo className="mx-auto h-14 w-auto lg:hidden" />
              <p className="text-muted-foreground text-sm">{t('application')}</p>
              <h1 className="text-2xl font-semibold tracking-tight">{titre}</h1>
              {description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
            </div>

            {children}

            <p lang="en" className="text-muted-foreground text-center text-sm lg:hidden">
              <span className="text-foreground block font-medium">{tApplication('slogan')}</span>
              {tApplication('sousSlogan')}
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
