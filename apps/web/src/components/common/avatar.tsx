import type * as React from 'react';

/** Les initiales d'un nom complet, en pastille. Décoratif : le nom est écrit à côté. */
export function Avatar({ nom }: { nom: string }): React.JSX.Element {
  const mots = nom.trim().split(/\s+/u);
  const initiales = [mots[0], mots.length > 1 ? mots[mots.length - 1] : undefined]
    .map((mot) => mot?.charAt(0) ?? '')
    .join('')
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="bg-primary-surface text-primary-on-surface flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
    >
      {initiales}
    </span>
  );
}
