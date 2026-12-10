'use client';

import { PAGE_SIZE_DEFAULT, pageCount, type ErrorCode } from '@hrp/shared';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ErrorBanner } from '@/components/common/error-banner';
import { EmptyState } from '@/components/common/empty-state';
import { LoadingState } from '@/components/common/loading-state';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

export type SortDirection = 'asc' | 'desc';

export interface SortState {
  column: string;
  direction: SortDirection;
}

export interface DataTableColumn<TRow> {
  /** Clé stable de la colonne, utilisée pour le tri et comme clé React. */
  key: string;
  header: string;
  /** Rendu de la cellule. */
  cell: (row: TRow) => React.ReactNode;
  sortable?: boolean;
  /** Alignement — `right` pour les nombres. */
  align?: 'left' | 'right';
}

export interface DataTableProps<TRow> {
  columns: readonly DataTableColumn<TRow>[];
  rows: readonly TRow[];
  rowKey: (row: TRow) => string;
  /** Légende du tableau, lue par les lecteurs d'écran. Obligatoire. */
  caption: string;

  total?: number;
  page?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;

  sort?: SortState | undefined;
  onSortChange?: (sort: SortState) => void;

  loading?: boolean;
  errorCode?: ErrorCode | undefined;
  onRetry?: () => void;

  /** Contenu affiché lorsque la collection est vide. */
  emptyDescription?: string;
  /** Actions de ligne, rendues dans une dernière colonne. */
  rowActions?: (row: TRow) => React.ReactNode;
  className?: string;
}

/**
 * Tableau paginable avec tri (HRP-005).
 *
 * Tout est atteignable au clavier : les en-têtes triables sont des boutons,
 * la pagination est faite de boutons, les actions de ligne restent dans
 * l'ordre de tabulation (CA-3). L'état de tri est annoncé par `aria-sort`.
 */
export function DataTable<TRow>({
  columns,
  rows,
  rowKey,
  caption,
  total,
  page = 1,
  pageSize = PAGE_SIZE_DEFAULT,
  onPageChange,
  sort,
  onSortChange,
  loading = false,
  errorCode,
  onRetry,
  emptyDescription,
  rowActions,
  className,
}: DataTableProps<TRow>): React.JSX.Element {
  const t = useTranslations('tableau');
  const resolvedTotal = total ?? rows.length;
  const pages = pageCount(resolvedTotal, pageSize);

  if (errorCode) {
    return <ErrorBanner code={errorCode} {...(onRetry ? { onRetry } : {})} />;
  }
  if (loading) {
    return <LoadingState rows={4} {...(className ? { className } : {})} />;
  }
  if (rows.length === 0) {
    return <EmptyState {...(emptyDescription ? { description: emptyDescription } : {})} />;
  }

  function toggleSort(column: string): void {
    if (!onSortChange) return;
    const direction: SortDirection =
      sort?.column === column && sort.direction === 'asc' ? 'desc' : 'asc';
    onSortChange({ column, direction });
  }

  return (
    <div className={cn('space-y-3', className)}>
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow>
            {columns.map((column) => {
              const active = sort?.column === column.key;
              const ariaSort = active
                ? sort.direction === 'asc'
                  ? ('ascending' as const)
                  : ('descending' as const)
                : ('none' as const);

              return (
                <TableHead
                  key={column.key}
                  aria-sort={column.sortable ? ariaSort : undefined}
                  className={column.align === 'right' ? 'text-right' : undefined}
                >
                  {column.sortable && onSortChange ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className="inline-flex items-center gap-1.5 rounded-sm font-medium"
                      aria-label={
                        active && sort.direction === 'asc'
                          ? t('trierDecroissant')
                          : t('trierCroissant')
                      }
                    >
                      {column.header}
                      {active ? (
                        sort.direction === 'asc' ? (
                          <ArrowUp aria-hidden="true" className="size-3.5" />
                        ) : (
                          <ArrowDown aria-hidden="true" className="size-3.5" />
                        )
                      ) : (
                        <ArrowUpDown aria-hidden="true" className="size-3.5 opacity-50" />
                      )}
                    </button>
                  ) : (
                    column.header
                  )}
                </TableHead>
              );
            })}
            {rowActions ? (
              <TableHead className="text-right">
                <span className="sr-only">{t('actionsLigne')}</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={rowKey(row)}>
              {columns.map((column) => (
                <TableCell
                  key={column.key}
                  className={column.align === 'right' ? 'text-right' : undefined}
                >
                  {column.cell(row)}
                </TableCell>
              ))}
              {rowActions ? <TableCell className="text-right">{rowActions(row)}</TableCell> : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {t('resultats', { total: resolvedTotal })}
        </p>

        {onPageChange ? (
          <nav
            className="flex items-center gap-2"
            aria-label={t('pageCourante', { page, total: pages })}
          >
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
            >
              <ChevronLeft aria-hidden="true" />
              {t('pagePrecedente')}
            </Button>
            <span className="text-sm">{t('pageCourante', { page, total: pages })}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= pages}
              onClick={() => onPageChange(page + 1)}
            >
              {t('pageSuivante')}
              <ChevronRight aria-hidden="true" />
            </Button>
          </nav>
        ) : null}
      </div>
    </div>
  );
}
