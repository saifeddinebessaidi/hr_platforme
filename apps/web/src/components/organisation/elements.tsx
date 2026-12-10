'use client';

import type { StructureStatut } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';

/**
 * Éléments partagés par les trois onglets de `CFG-SET-001` (HRP-034).
 *
 * Les actions de ligne sont écrites une fois : archiver, réactiver et
 * supprimer se disent de la même façon d'un site, d'un département ou d'un
 * grade, et une suppression confirmée dans deux onglets sur trois serait
 * exactement l'incohérence qu'une duplication finit par produire.
 */

export function BandeauActions({
  erreur,
  succes,
}: {
  erreur: string | null;
  succes: string | null;
}): React.JSX.Element | null {
  if (!erreur && !succes) return null;

  return erreur ? (
    <p
      role="alert"
      className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
    >
      {erreur}
    </p>
  ) : (
    <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
      {succes}
    </p>
  );
}

export interface BoutonsDeLigneProps {
  statut: StructureStatut;
  enCours: boolean;
  /** Nom de la ligne, repris dans les confirmations. */
  nom: string;
  onModifier: () => void;
  onArchiver: () => void;
  onReactiver: () => void;
  onSupprimer: () => void;
  /**
   * Avertissement supplémentaire à l'archivage — le nombre d'employés et de
   * sous-départements concernés (`CA-3`). Absent : la confirmation ordinaire.
   */
  avertissementArchivage?: string | undefined;
  /** Appelé à l'ouverture de la confirmation d'archivage, pour aller chercher ce nombre. */
  onAvantArchivage?: (() => void) | undefined;
}

export function BoutonsDeLigne({
  statut,
  enCours,
  nom,
  onModifier,
  onArchiver,
  onReactiver,
  onSupprimer,
  avertissementArchivage,
  onAvantArchivage,
}: BoutonsDeLigneProps): React.JSX.Element {
  const t = useTranslations('parametres');

  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="ghost" disabled={enCours} onClick={onModifier}>
        {t('actions.modifier')}
      </Button>

      {statut === 'ARCHIVED' ? (
        <Button type="button" variant="ghost" disabled={enCours} onClick={onReactiver}>
          {t('actions.reactiver')}
        </Button>
      ) : (
        <ConfirmDialog
          title={t('confirmation.titreArchivage')}
          description={avertissementArchivage ?? t('confirmation.archivage', { nom })}
          confirmLabel={t('actions.archiver')}
          onConfirm={onArchiver}
          trigger={
            <Button type="button" variant="ghost" disabled={enCours} onClick={onAvantArchivage}>
              {t('actions.archiver')}
            </Button>
          }
        />
      )}

      {/*
        La suppression est confirmée, et le refus serveur reste le vrai
        garde-fou : une ligne citée par un dossier répond 409 quoi qu'on
        clique ici (`HRP-033`, CA-2).
      */}
      <ConfirmDialog
        title={t('confirmation.titreSuppression')}
        description={t('confirmation.suppression', { nom })}
        confirmLabel={t('actions.supprimer')}
        destructive
        onConfirm={onSupprimer}
        trigger={
          <Button type="button" variant="ghost" disabled={enCours}>
            {t('actions.supprimer')}
          </Button>
        }
      />
    </div>
  );
}
