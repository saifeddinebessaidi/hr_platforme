'use client';

import { ERROR_CODES } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorBanner } from '@/components/common/error-banner';
import { FormField } from '@/components/common/form-field';
import { LoadingState } from '@/components/common/loading-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatDate } from '@/lib/format';

interface LigneDemo {
  id: string;
  nom: string;
  departement: string;
  embauche: string;
  statut: string;
}

const LIGNES: readonly LigneDemo[] = [
  {
    id: '1',
    nom: 'A. Benali',
    departement: 'Ingénierie',
    embauche: '2023-09-04T00:00:00Z',
    statut: 'Actif',
  },
  {
    id: '2',
    nom: 'C. Mansouri',
    departement: 'Ressources humaines',
    embauche: '2021-02-15T00:00:00Z',
    statut: 'Actif',
  },
  {
    id: '3',
    nom: 'L. Trabelsi',
    departement: 'Commercial',
    embauche: '2024-11-02T00:00:00Z',
    statut: 'Pré-intégration',
  },
];

function Section({
  titre,
  children,
}: {
  titre: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="space-y-3">
      <h2 className="border-border border-b pb-1 text-lg font-semibold">{titre}</h2>
      {children}
    </section>
  );
}

export function ComponentGallery(): React.JSX.Element {
  const t = useTranslations('demonstration');
  const tActions = useTranslations('actions');
  const [tri, setTri] = React.useState<{ column: string; direction: 'asc' | 'desc' }>({
    column: 'nom',
    direction: 'asc',
  });
  const [page, setPage] = React.useState(1);

  const colonnes: readonly DataTableColumn<LigneDemo>[] = [
    { key: 'nom', header: t('colonne.nom'), cell: (l) => l.nom, sortable: true },
    {
      key: 'departement',
      header: t('colonne.departement'),
      cell: (l) => l.departement,
      sortable: true,
    },
    { key: 'embauche', header: t('colonne.embauche'), cell: (l) => formatDate(l.embauche) },
    { key: 'statut', header: t('colonne.statut'), cell: (l) => l.statut },
  ];

  const lignesTriees = [...LIGNES].sort((a, b) => {
    const champ = tri.column as keyof LigneDemo;
    const comparaison = String(a[champ]).localeCompare(String(b[champ]), 'fr');
    return tri.direction === 'asc' ? comparaison : -comparaison;
  });

  return (
    <div className="space-y-10">
      <Section titre={t('section.tableau')}>
        <h3 className="text-muted-foreground text-sm">{t('etat.normal')}</h3>
        <DataTable
          columns={colonnes}
          rows={lignesTriees}
          rowKey={(l) => l.id}
          caption={t('section.tableau')}
          total={LIGNES.length}
          page={page}
          pageSize={25}
          onPageChange={setPage}
          sort={tri}
          onSortChange={setTri}
          rowActions={() => (
            <Button variant="ghost" size="sm">
              {tActions('modifier')}
            </Button>
          )}
        />

        <h3 className="text-muted-foreground text-sm">{t('etat.chargement')}</h3>
        <DataTable
          columns={colonnes}
          rows={[]}
          rowKey={(l) => l.id}
          caption={t('section.tableau')}
          loading
        />

        <h3 className="text-muted-foreground text-sm">{t('etat.vide')}</h3>
        <DataTable
          columns={colonnes}
          rows={[]}
          rowKey={(l) => l.id}
          caption={t('section.tableau')}
          emptyDescription={t('videDescription')}
        />

        <h3 className="text-muted-foreground text-sm">{t('etat.erreur')}</h3>
        <DataTable
          columns={colonnes}
          rows={[]}
          rowKey={(l) => l.id}
          caption={t('section.tableau')}
          errorCode={ERROR_CODES.INTERNAL_ERROR}
          onRetry={() => undefined}
        />
      </Section>

      <Section titre={t('section.formulaire')}>
        <div className="grid max-w-xl gap-4 sm:grid-cols-2">
          <FormField id="demo-normal" label={t('champ.libelle')} hint={t('champ.aide')} required>
            <Input defaultValue="Chargé de recrutement" />
          </FormField>
          <FormField id="demo-erreur" label={t('champ.libelle')} error={t('champ.erreur')} required>
            <Input defaultValue="RH" />
          </FormField>
        </div>
      </Section>

      <Section titre={t('section.confirmation')}>
        <ConfirmDialog
          destructive
          title={t('confirmation.titre')}
          description={t('confirmation.description')}
          trigger={<Button variant="destructive">{t('confirmation.declencher')}</Button>}
          onConfirm={() => undefined}
        />
      </Section>

      <Section titre={t('section.vide')}>
        <EmptyState description={t('videDescription')} />
      </Section>

      <Section titre={t('section.chargement')}>
        <LoadingState rows={2} />
      </Section>

      <Section titre={t('section.erreur')}>
        <div className="space-y-3">
          <ErrorBanner code={ERROR_CODES.VALIDATION_FAILED} />
          <ErrorBanner
            code={ERROR_CODES.INTERNAL_ERROR}
            traceId="9f1c2d4e-7a3b-4c88-9e21-0b5d6f7a8c90"
            onRetry={() => undefined}
          />
        </div>
      </Section>
    </div>
  );
}
