'use client';

import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type * as React from 'react';

export interface Crumb {
  label: string;
  href?: string;
}

/** Fil d'Ariane. Le dernier élément porte `aria-current="page"` et n'est pas un lien. */
export function Breadcrumbs({ items }: { items: readonly Crumb[] }): React.JSX.Element | null {
  const t = useTranslations('navigation');
  if (items.length === 0) return null;

  return (
    <nav aria-label={t('filAriane')}>
      <ol className="text-muted-foreground flex flex-wrap items-center gap-1 text-sm">
        {items.map((item, index) => {
          const dernier = index === items.length - 1;
          return (
            <li key={`${item.label}-${index}`} className="flex items-center gap-1">
              {index > 0 ? <ChevronRight aria-hidden="true" className="size-3.5" /> : null}
              {item.href && !dernier ? (
                <Link
                  href={item.href as never}
                  className="hover:text-foreground underline-offset-4 hover:underline"
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  {...(dernier ? { 'aria-current': 'page' as const } : {})}
                  className={dernier ? 'text-foreground font-medium' : undefined}
                >
                  {item.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
