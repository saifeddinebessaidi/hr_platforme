'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export interface ConfirmDialogProps {
  title: string;
  description: string;
  /** Élément déclencheur. Il garde son propre libellé et son focus. */
  trigger: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `true` pour une action destructive : le bouton de confirmation change d'aspect. */
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
}

/**
 * Boîte de dialogue de confirmation (HRP-005).
 *
 * Le focus est piégé dans la boîte et revient au déclencheur à la fermeture
 * (comportement Radix). L'action destructive n'est jamais le bouton par
 * défaut : l'annulation reçoit le focus initial.
 */
export function ConfirmDialog({
  title,
  description,
  trigger,
  confirmLabel,
  cancelLabel,
  destructive = false,
  onConfirm,
}: ConfirmDialogProps): React.JSX.Element {
  const t = useTranslations('actions');
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);

  async function handleConfirm(): Promise<void> {
    setPending(true);
    try {
      await onConfirm();
      setOpen(false);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={t('fermer')}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={pending}>
              {cancelLabel ?? t('annuler')}
            </Button>
          </DialogClose>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            onClick={() => void handleConfirm()}
            disabled={pending}
          >
            {confirmLabel ?? t('confirmer')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
