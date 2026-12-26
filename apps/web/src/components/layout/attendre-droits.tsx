'use client';

import * as React from 'react';
import { LoadingState } from '@/components/common/loading-state';
import { useContexteUtilisateur } from './contexte-utilisateur';

/**
 * Attend les droits avant de monter l'écran.
 *
 * Les rapports choisissent leur **porte** d'après les permissions : montés
 * avant qu'elles soient connues, ils appelaient d'abord celle de l'équipe et
 * laissaient un 403 au journal à chaque ouverture.
 */
export function AttendreDroits({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { chargement } = useContexteUtilisateur();
  return chargement ? <LoadingState /> : <>{children}</>;
}
