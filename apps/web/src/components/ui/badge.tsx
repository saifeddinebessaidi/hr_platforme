import * as React from 'react';
import { cn } from '@/lib/utils';

export type TonBadge = 'neutre' | 'succes' | 'attente' | 'alerte' | 'refus' | 'marque';

const TONS: Record<TonBadge, string> = {
  neutre: 'bg-muted text-muted-foreground',
  succes: 'bg-success-surface text-success-on-surface',
  attente: 'bg-pending-surface text-pending-on-surface',
  alerte: 'bg-warning-surface text-warning-on-surface',
  refus: 'bg-destructive-surface text-destructive-on-surface',
  marque: 'bg-primary-surface text-primary-on-surface',
};

/**
 * Le ton d'un statut. La couleur n'est jamais seule : le badge porte toujours
 * le libellé du statut. Un statut inconnu reste neutre.
 */
const TON_PAR_STATUT: Record<string, TonBadge> = {
  ACTIVE: 'succes',
  APPROVED: 'succes',
  VALIDEE: 'succes',
  FINALISEE: 'succes',
  FINALIZED: 'succes',
  AUTORISEE: 'succes',
  VERSEE: 'succes',
  POURVUE: 'succes',
  PUBLIE: 'succes',
  PUBLIEE: 'succes',
  TERMINEE: 'succes',
  TRAITEE: 'succes',
  RETENUE: 'succes',
  ATTEINT: 'succes',
  LANCEE: 'marque',
  EN_COURS: 'marque',
  OUVERTE: 'marque',
  OUVERTE_INTERNE: 'marque',
  OUVERTE_EXTERNE: 'marque',
  SOUMISE: 'attente',
  SUBMITTED: 'attente',
  EN_ATTENTE: 'attente',
  EN_VALIDATION: 'attente',
  APPROUVEE: 'succes',
  PUBLISHED: 'succes',
  LAUNCHED: 'marque',
  REJETEE: 'refus',
  PENDING: 'attente',
  INVITED: 'attente',
  PRE_ONBOARDING: 'attente',
  NOTICE: 'alerte',
  LOCKED: 'alerte',
  REJECTED: 'refus',
  REFUSEE: 'refus',
  SUSPENDED: 'refus',
  DISABLED: 'refus',
  NON_ATTEINT: 'refus',
};

export function tonDuStatut(statut: string): TonBadge {
  return TON_PAR_STATUT[statut.toUpperCase()] ?? 'neutre';
}

export function Badge({
  ton = 'neutre',
  className,
  ...props
}: React.ComponentProps<'span'> & { ton?: TonBadge }): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex w-fit items-center rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap',
        TONS[ton],
        className,
      )}
      {...props}
    />
  );
}

/** Le cas courant : un statut et son libellé déjà traduit. */
export function BadgeStatut({
  statut,
  children,
}: {
  statut: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return <Badge ton={tonDuStatut(statut)}>{children}</Badge>;
}
