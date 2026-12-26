import * as React from 'react';
import { cn } from '@/lib/utils';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<'textarea'>>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        className={cn(
          'border-input bg-card min-h-24 w-full rounded-md border px-3 py-2 text-sm',
          'focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none',
          'read-only:bg-muted disabled:cursor-not-allowed disabled:opacity-60',
          'aria-[invalid=true]:border-destructive',
          className,
        )}
        {...props}
      />
    );
  },
);
