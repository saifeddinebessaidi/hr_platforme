import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { ListeNotifications } from '@/components/notifications/liste-notifications';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('notifications');
  return { title: t('titre') };
}

/** Écran `PLT-NOT-001` — mes notifications (HRP-030). */
export default async function NotificationsPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('notifications');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('description')}</p>
      </div>

      <ListeNotifications />
    </div>
  );
}
