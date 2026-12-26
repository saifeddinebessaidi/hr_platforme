import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Primitives de tableau.
 *
 * Le conteneur défile horizontalement de lui-même : sur un téléphone, c'est le
 * tableau qui défile, jamais la page (HRP-005, CA-2). `relative` y retient les textes
 * `sr-only`, qui élargiraient sinon la page.
 */
export function Table({ className, ...props }: React.ComponentProps<'table'>): React.JSX.Element {
  return (
    <div className="border-border-soft bg-card shadow-card relative w-full overflow-x-auto rounded-xl border">
      <table className={cn('w-full caption-bottom text-sm', className)} {...props} />
    </div>
  );
}

export function TableHeader(props: React.ComponentProps<'thead'>): React.JSX.Element {
  return <thead className="bg-muted/60 text-muted-foreground" {...props} />;
}

export function TableBody(props: React.ComponentProps<'tbody'>): React.JSX.Element {
  return <tbody {...props} />;
}

export function TableRow({ className, ...props }: React.ComponentProps<'tr'>): React.JSX.Element {
  return (
    <tr
      className={cn(
        'border-border-soft hover:bg-muted/40 border-b transition-colors last:border-0',
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({ className, ...props }: React.ComponentProps<'th'>): React.JSX.Element {
  return (
    <th
      scope="col"
      className={cn('px-4 py-3 text-left align-middle text-xs font-semibold', className)}
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: React.ComponentProps<'td'>): React.JSX.Element {
  return <td className={cn('px-4 py-3 align-middle', className)} {...props} />;
}

export function TableCaption({
  className,
  ...props
}: React.ComponentProps<'caption'>): React.JSX.Element {
  return <caption className={cn('text-muted-foreground mt-2 text-sm', className)} {...props} />;
}
