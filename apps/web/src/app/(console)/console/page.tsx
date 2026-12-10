import { redirect } from 'next/navigation';

/**
 * Racine de la console : elle n'a pas d'écran propre (HRP-019).
 *
 * La liste des entreprises est le premier écran de l'exploitation, et le
 * restera quand la création (`HRP-020`) et la suspension (`HRP-021`)
 * s'ajouteront — elles partent toutes les deux d'une entreprise de cette
 * liste. Rediriger plutôt qu'inventer un tableau de bord vide évite un écran
 * que personne ne regarderait.
 */
export default function ConsolePage(): never {
  redirect('/console/entreprises');
}
