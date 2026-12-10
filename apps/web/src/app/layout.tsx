import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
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

  return (
    <html lang={DEFAULT_LOCALE} dir={LOCALE_DIRECTION[DEFAULT_LOCALE]} suppressHydrationWarning>
      <body>
        {/*
          Le gabarit applicatif n'est pas posé ici mais dans le groupe de
          routes `(app)` : l'écran de connexion est public et ne doit afficher
          ni navigation ni compte utilisateur (HRP-013).
        */}
        <ThemeProvider>
          <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
