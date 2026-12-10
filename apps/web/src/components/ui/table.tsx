import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Primitives de tableau.
 *
 * Le conteneur défile horizontalement de lui-même : sur un téléphone, c'est le
 * tableau qui défile, jamais la page (HRP-005, CA-2).
 */
export function Table({ className, ...props }: React.ComponentProps<'table'>): React.JSX.Element {
  return (
    <div className="border-border w-full overflow-x-auto rounded-md border">
      <table className={cn('w-full caption-bottom text-sm', className)} {...props} />
    </div>
  );
}

export function TableHeader(props: React.ComponentProps<'thead'>): React.JSX.Element {
  return <thead className="bg-muted" {...props} />;
}

export function TableBody(props: React.ComponentProps<'tbody'>): React.JSX.Element {
  return <tbody {...props} />;
}

export function TableRow({ className, ...props }: React.ComponentProps<'tr'>): React.JSX.Element {
  return <tr className={cn('border-border border-b last:border-0', className)} {...props} />;
}

export function TableHead({ className, ...props }: React.ComponentProps<'th'>): React.JSX.Element {
  return (
    <th
      scope="col"
      className={cn('px-4 py-3 text-left align-middle font-medium', className)}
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
