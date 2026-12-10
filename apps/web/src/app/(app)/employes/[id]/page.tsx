import type * as React from 'react';
import { FicheEmploye } from '@/components/employes/fiche-employe';

/**
 * Écran `EMP-PRO-001` — fiche employé (HRP-040).
 *
 * Page serveur minimale : le titre est le nom de la personne, qui n'est connu
 * qu'après lecture — il est donc posé par le composant, et non ici. Les droits
 * ne sont pas vérifiés sur cette page : masquer n'est jamais protéger
 * (`HRP-031`), et l'API répond 403 ou 404 selon le cas.
 */
export default async function FicheEmployePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ onglet?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  // `?onglet=` : les liens du centre d'actions RH mènent à un onglet précis.
  const { onglet } = await searchParams;
  return (
    <FicheEmploye employeId={id} ongletInitial={typeof onglet === 'string' ? onglet : undefined} />
  );
}
