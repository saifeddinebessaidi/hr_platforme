'use client';

import {
  PAGE_SIZE_DEFAULT,
  lienNotification,
  type NotificationOuverteResponse,
  type NotificationResponse,
  type NotificationsPage,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { Button } from '@/components/ui/button';
import { apiFetch, ApiError, type ClientErrorCode } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/**
 * Écran `PLT-NOT-001` — mes notifications (HRP-030).
 *
 * Le destinataire n'est jamais passé : l'API le déduit de la session. Cet
 * écran ne sait donc même pas pour qui il demande, ce qui est exactement la
 * propriété recherchée.
 */
export function ListeNotifications(): React.JSX.Element {
  const t = useTranslations('notifications');
  const router = useRouter();

  const [page, setPage] = React.useState(1);
  const [rechargement, setRechargement] = React.useState(0);
  const requete = `/notifications?page=${page}&pageSize=${PAGE_SIZE_DEFAULT}#${rechargement}`;

  const [reponse, setReponse] = React.useState<{
    requete: string;
    page?: NotificationsPage;
    erreur?: ClientErrorCode;
  } | null>(null);

  React.useEffect(() => {
    const controleur = new AbortController();

    apiFetch<NotificationsPage>(`/notifications?page=${page}&pageSize=${PAGE_SIZE_DEFAULT}`, {
      signal: controleur.signal,
    })
      .then((resultat) => setReponse({ requete, page: resultat }))
      .catch((cause: unknown) => {
        if (controleur.signal.aborted) return;
        setReponse({
          requete,
          erreur: cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR',
        });
      });

    return () => controleur.abort();
  }, [page, requete]);

  const chargement = reponse?.requete !== requete;
  const resultat = reponse?.requete === requete ? (reponse.page ?? null) : null;
  const erreur = reponse?.requete === requete ? reponse.erreur : undefined;

  const recharger = (): void => setRechargement((valeur) => valeur + 1);

  /**
   * Ouvre la notification : elle passe en lue, puis on va à la ressource
   * (`CA-2`). La navigation n'a lieu qu'**après** la réponse, qui dit si la
   * ressource est encore atteignable (`HRP-028`, CA-5).
   */
  async function ouvrir(notification: NotificationResponse): Promise<void> {
    try {
      const ouverte = await apiFetch<NotificationOuverteResponse>(
        `/notifications/${notification.id}/lue`,
        { method: 'PATCH' },
      );

      const lien = ouverte.accessible
        ? lienNotification(ouverte.resourceType, ouverte.resourceId)
        : null;

      recharger();
      if (lien) router.push(lien as never);
    } catch {
      recharger();
    }
  }

  async function toutMarquerLu(): Promise<void> {
    try {
      await apiFetch('/notifications/tout-lire', { method: 'POST' });
    } finally {
      recharger();
    }
  }

  const colonnes: readonly DataTableColumn<NotificationResponse>[] = [
    {
      key: 'message',
      header: t('colonnes.message'),
      cell: (notification) => <Message notification={notification} />,
    },
    {
      key: 'createdAt',
      header: t('colonnes.date'),
      cell: (notification) => formatDateTime(notification.createdAt),
    },
    {
      key: 'readAt',
      header: t('colonnes.etat'),
      cell: (notification) => (notification.readAt ? t('lue') : <strong>{t('nonLue')}</strong>),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button
          type="button"
          variant="ghost"
          onClick={toutMarquerLu}
          disabled={(resultat?.nonLues ?? 0) === 0}
        >
          {t('toutMarquerLue')}
        </Button>
      </div>

      <DataTable
        columns={colonnes}
        rows={resultat?.items ?? []}
        rowKey={(notification) => notification.id}
        caption={t('legende')}
        total={resultat?.total ?? 0}
        page={page}
        pageSize={resultat?.pageSize ?? PAGE_SIZE_DEFAULT}
        onPageChange={setPage}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={recharger}
        emptyDescription={t('vide')}
        rowActions={(notification) => (
          <Button type="button" variant="ghost" size="sm" onClick={() => void ouvrir(notification)}>
            {t('ouvrir')}
          </Button>
        )}
      />
    </div>
  );
}

/**
 * Rend la phrase à partir de la clé et des variables (`HRP-028`, CA-3).
 *
 * C'est le seul endroit où la phrase existe : la base ne stocke que la clé,
 * et c'est ce qui permettra d'ajouter une langue sans réécrire l'historique.
 */
function Message({ notification }: { notification: NotificationResponse }): React.JSX.Element {
  const t = useTranslations();

  return (
    <span>{t(notification.messageKey as never, (notification.variables ?? {}) as never)}</span>
  );
}
