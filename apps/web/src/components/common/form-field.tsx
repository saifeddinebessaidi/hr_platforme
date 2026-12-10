'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

/** Attributs d'accessibilité injectés dans le contrôle enfant. */
interface ControlProps {
  id?: string | undefined;
  'aria-invalid'?: boolean | undefined;
  'aria-describedby'?: string | undefined;
  'aria-required'?: boolean | undefined;
}

export interface FormFieldProps {
  /** Identifiant du contrôle, utilisé pour lier le libellé et les messages. */
  id: string;
  label: string;
  /** Texte d'aide affiché sous le champ. */
  hint?: string | undefined;
  /** Message d'erreur de validation, déjà traduit. */
  error?: string | undefined;
  required?: boolean | undefined;
  className?: string | undefined;
  children: React.ReactElement<ControlProps>;
}

/**
 * Champ de formulaire avec affichage des erreurs de validation (HRP-005).
 *
 * Le contrôle reçoit `aria-invalid` et `aria-describedby` : le message
 * d'erreur est lu par le lecteur d'écran au moment où le champ prend le focus,
 * et non seulement signalé par une bordure rouge.
 */
export function FormField({
  id,
  label,
  hint,
  error,
  required = false,
  className,
  children,
}: FormFieldProps): React.JSX.Element {
  const t = useTranslations('formulaire');
  const hintId = `${id}-aide`;
  const errorId = `${id}-erreur`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');

  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>
        {label}
        {required ? (
          <span className="text-destructive ml-1" aria-hidden="true">
            *
          </span>
        ) : (
          <span className="text-muted-foreground ml-1 text-xs font-normal">({t('optionnel')})</span>
        )}
      </Label>

      {React.cloneElement(children, {
        id,
        ...(error ? { 'aria-invalid': true } : {}),
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(required ? { 'aria-required': true } : {}),
      } satisfies ControlProps)}

      {hint ? (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="text-destructive-on-surface text-xs font-medium">
          {error}
        </p>
      ) : null}
    </div>
  );
}
