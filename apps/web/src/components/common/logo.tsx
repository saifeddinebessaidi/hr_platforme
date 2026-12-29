import type * as React from 'react';

/**
 * Le signe de PeopleX : une personne prolongée par un ruban en huit couché.
 *
 * La silhouette suit la couleur du texte, le ruban celle de la marque
 * (`--brand`) : le signe reste lisible dans les deux thèmes sans second
 * dessin. Il est décoratif — le nom est toujours écrit à côté. Le même tracé
 * sert à l'icône d'onglet, `src/app/icon.svg`.
 */
export function Logo({
  className,
  uni = false,
}: {
  className?: string;
  /** D'une seule couleur, celle du texte : sur un fond coloré, le ruban s'y perdrait. */
  uni?: boolean;
}): React.JSX.Element {
  return (
    <svg viewBox="53 33 224 149" fill="none" aria-hidden="true" className={className}>
      <g stroke="currentColor" strokeWidth="16">
        <circle cx="113.5" cy="75" r="30" />
        <path d="M65 145.3C65 125 86 107 112 107C128 107 141 113 151 123" />
        <path
          d="M73.0 145.0L73.2 146.7L73.6 148.2L74.4 149.8L75.5 151.4L77.1 153.0L79.1 154.6L81.6 156.1L84.5 157.5L87.9 158.8L91.7 159.9L95.8 160.8L100.2 161.5L105.0 161.9L110.0 162.0L110.0 163.0L104.9 163.1L100.0 163.3L95.3 163.6L90.6 164.0L86.1 164.2L81.7 164.2L77.3 164.0L73.0 163.4L68.8 162.2L64.9 160.3L61.5 157.5L59.1 153.8L57.5 149.6L57.0 145.0Z"
          fill="currentColor"
          stroke="none"
        />
      </g>
      <g className={uni ? undefined : 'text-brand'} stroke="currentColor" strokeWidth="16">
        <path d="M109.7 170C165 170 172 85 224 85C248 85 265 103 265 127.3" />
        <path
          d="M57.0 145.0L57.4 149.6L58.7 154.0L60.6 158.0L63.3 161.7L66.4 164.9L70.0 167.7L73.9 170.1L78.2 172.2L82.8 174.0L87.8 175.4L92.9 176.5L98.4 177.3L104.1 177.8L110.0 178.0L110.0 162.0L105.0 162.1L100.1 162.3L95.5 162.7L90.9 163.0L86.4 163.2L82.0 163.3L77.8 163.1L73.6 162.5L69.5 161.4L65.7 159.6L62.3 157.1L59.5 153.7L57.7 149.6L57.0 145.0Z"
          fill="currentColor"
          stroke="none"
        />
        <path
          d="M257.0 127.0L256.8 131.5L256.2 135.7L255.1 139.6L253.8 143.2L252.0 146.6L250.0 149.6L247.7 152.4L245.1 154.8L242.2 156.9L239.1 158.7L235.7 160.1L232.1 161.1L228.2 161.8L224.0 162.0L224.0 163.0L228.3 163.0L232.5 163.0L236.7 162.8L240.9 162.4L245.3 161.7L249.8 160.4L254.2 158.6L258.6 156.0L262.7 152.8L266.4 148.8L269.5 144.1L271.4 138.8L272.6 133.0L273.0 127.0Z"
          fill="currentColor"
          stroke="none"
        />
      </g>
      <g stroke="currentColor" strokeWidth="16">
        <path d="M177 143C190 158 205 170 224.3 170" />
        <path
          d="M273.0 127.0L272.7 133.0L271.8 138.9L270.4 144.4L268.4 149.7L265.9 154.6L262.8 159.2L259.3 163.4L255.3 167.1L250.9 170.3L246.1 173.0L241.0 175.2L235.6 176.7L229.9 177.7L224.0 178.0L224.0 162.0L228.2 162.0L232.3 162.0L236.3 161.9L240.5 161.5L244.8 160.8L249.1 159.6L253.5 157.9L257.8 155.4L261.8 152.3L265.5 148.4L268.6 143.8L271.0 138.7L272.5 133.0L273.0 127.0Z"
          fill="currentColor"
          stroke="none"
        />
      </g>
    </svg>
  );
}
