import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Liste déroulante **native** : le clavier, le lecteur d'écran et la roue de
 * sélection d'un téléphone sont fournis par le navigateur.
 */
export const Select = React.forwardRef<HTMLSelectElement, React.ComponentProps<'select'>>(
  function Select({ className, ...props }, ref) {
    return (
      <select
        ref={ref}
        className={cn(
          'border-input bg-card flex h-10 w-full rounded-md border px-3 text-sm',
          'disabled:cursor-not-allowed disabled:opacity-60',
          'aria-[invalid=true]:border-destructive',
          className,
        )}
        {...props}
      />
    );
  },
);
