import {
  COLONNES_EXPORT_PAIE,
  CSV_BOM,
  ligneCsv,
  type ElementPaie,
  type ExportPaie,
} from '@hrp/shared';

/**
 * Le fichier de paie (`HRP-134`, `CA-1`) : une ligne par élément, le
 * matricule en tête, les quantités en entiers signés — demi-journées et
 * centimes (ADR 0001) — pour qu'aucun séparateur décimal ne se perde entre
 * deux systèmes. Les en-têtes sont des **noms de colonnes**, pas de
 * l'interface : un système de paie les mappe une fois et ne doit pas les voir
 * changer à la traduction suivante.
 *
 * La période et les domaines fermés voyagent dans le nom du fichier et dans
 * l'en-tête HTTP plutôt que dans une ligne de commentaire, qu'aucun lecteur
 * CSV ne sait ignorer.
 */
export function csvPaie(contenu: ExportPaie): string {
  return (
    CSV_BOM +
    ligneCsv([...COLONNES_EXPORT_PAIE]) +
    contenu.elements.map((element) => ligneCsv(cellules(element))).join('')
  );
}

function cellules(e: ElementPaie): (string | number | null)[] {
  return [
    e.matricule,
    e.nature,
    e.sens,
    e.code,
    e.libelle,
    e.debut,
    e.fin,
    e.demiJournees,
    e.montantCentimes,
    e.devise,
    e.reference,
    e.enregistreLe,
    e.id,
  ];
}

export function nomFichierPaie(contenu: ExportPaie, format: 'csv' | 'json'): string {
  return `elements-paie-${contenu.periode.du}-${contenu.periode.au}.${format}`;
}
