import * as React from 'react';
import { cn } from '@/lib/utils';
import { ChampDate } from './champ-date';

/** `type="date"` rend le sélecteur français, au même contrat que le champ natif. */
export const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<'input'>>(
  function Input({ className, type = 'text', ...props }, ref) {
    if (type === 'date') return <ChampDate ref={ref} className={className} {...props} />;
    return (
      <input
        ref={ref}
        type={type}
        className={cn(
          'border-input bg-card placeholder:text-muted-foreground flex h-10 w-full rounded-md border px-3 py-2 text-sm',
          'disabled:cursor-not-allowed disabled:opacity-60',
          'aria-[invalid=true]:border-destructive',
          props.readOnly && 'bg-muted',
          className,
        )}
        {...props}
      />
    );
  },
);
