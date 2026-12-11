import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type * as React from 'react';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { DEFAULT_LOCALE, LOCALE_DIRECTION } from '@/i18n/config';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('application');
  return { title: t('nom'), description: t('description') };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const messages = await getMessages();
  // Nonce tiré par `src/proxy.ts`. Le lire rend aussi la page dynamique, ce
  // que le nonce exige : une page prérendue porterait un nonce figé.
  const nonce = (await headers()).get('x-nonce') ?? undefined;

  return (
    <html lang={DEFAULT_LOCALE} dir={LOCALE_DIRECTION[DEFAULT_LOCALE]} suppressHydrationWarning>
      <body>
        {/*
          Le gabarit applicatif n'est pas posé ici mais dans le groupe de
          routes `(app)` : l'écran de connexion est public et ne doit afficher
          ni navigation ni compte utilisateur (HRP-013).
        */}
        <ThemeProvider nonce={nonce}>
          <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
