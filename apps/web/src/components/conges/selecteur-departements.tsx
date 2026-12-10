'use client';

import { DEPARTEMENTS_PAR_CALENDRIER } from '@hrp/shared';
import { Building2, Check, ChevronDown, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { cn } from '@/lib/utils';

export interface DepartementChoix {
  id: string;
  nom: string;
}

/** Au-delà, une recherche évite de parcourir la liste à l'œil. */
const SEUIL_RECHERCHE = 8;

/**
 * Choix de plusieurs départements pour le calendrier d'équipe.
 *
 * Un bouton qui déplie une liste de cases à cocher — le motif « disclosure »,
 * et non une `listbox` multiple : des cases se lisent et se cochent au
 * clavier sans rien apprendre, là où une liste multiple exige Maj et Ctrl.
 * La sélection reste visible hors du panneau, en pastilles retirables une à
 * une. Le plafond est celui que le serveur applique
 * (`DEPARTEMENTS_PAR_CALENDRIER`) : une case qu'on coche pour se faire
 * refuser serait une porte peinte.
 */
export function SelecteurDepartements({
  departements,
  choisis,
  changer,
}: {
  departements: readonly DepartementChoix[];
  choisis: readonly string[];
  changer: (ids: string[]) => void;
}): React.JSX.Element {
  const t = useTranslations('conges.espace.vue');
  const [ouvert, setOuvert] = React.useState(false);
  const [recherche, setRecherche] = React.useState('');
  const racine = React.useRef<HTMLDivElement>(null);
  const bouton = React.useRef<HTMLButtonElement>(null);
  const idPanneau = React.useId();

  React.useEffect(() => {
    if (!ouvert) return;
    const clic = (evenement: MouseEvent): void => {
      if (!racine.current?.contains(evenement.target as Node)) setOuvert(false);
    };
    const touche = (evenement: KeyboardEvent): void => {
      if (evenement.key === 'Escape') {
        setOuvert(false);
        bouton.current?.focus();
      }
    };
    document.addEventListener('mousedown', clic);
    document.addEventListener('keydown', touche);
    return () => {
      document.removeEventListener('mousedown', clic);
      document.removeEventListener('keydown', touche);
    };
  }, [ouvert]);

  const selection = new Set(choisis);
  const nomDe = new Map(departements.map((d) => [d.id, d.nom]));
  const choisisConnus = choisis.filter((id) => nomDe.has(id));
  const plein = selection.size >= DEPARTEMENTS_PAR_CALENDRIER;
  const filtre = recherche.trim().toLocaleLowerCase('fr');
  const visibles = filtre
    ? departements.filter((d) => d.nom.toLocaleLowerCase('fr').includes(filtre))
    : departements;

  const resume =
    choisisConnus.length === 0
      ? t('tous')
      : choisisConnus.length === 1
        ? (nomDe.get(choisisConnus[0] as string) as string)
        : t('plusieurs', { nombre: choisisConnus.length });

  function basculer(id: string): void {
    changer(selection.has(id) ? choisis.filter((c) => c !== id) : [...choisis, id]);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div ref={racine} className="relative">
        <button
          ref={bouton}
          type="button"
          aria-expanded={ouvert}
          aria-controls={idPanneau}
          aria-label={t('resume', { selection: resume })}
          onClick={() => setOuvert((o) => !o)}
          className={cn(
            'border-input bg-card hover:bg-muted/60 inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm',
            choisisConnus.length > 0 &&
              'border-primary/40 text-primary-on-surface bg-primary-surface',
          )}
        >
          <Building2 aria-hidden="true" className="size-4" />
          <span className="max-w-40 truncate">{resume}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn('size-4 transition-transform', ouvert && 'rotate-180')}
          />
        </button>

        {ouvert ? (
          <div
            id={idPanneau}
            className="bg-card border-border-soft shadow-card absolute right-0 z-30 mt-2 w-72 rounded-xl border p-3"
          >
            <fieldset className="space-y-2">
              <legend className="text-muted-foreground mb-2 text-xs font-medium">
                {t('departements')}
              </legend>
              {departements.length > SEUIL_RECHERCHE ? (
                <input
                  type="search"
                  value={recherche}
                  onChange={(e) => setRecherche(e.target.value)}
                  aria-label={t('rechercher')}
                  placeholder={t('rechercher')}
                  className="border-input bg-background h-8 w-full rounded-md border px-2 text-sm"
                />
              ) : null}
              <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                {visibles.map((departement) => {
                  const coche = selection.has(departement.id);
                  return (
                    <li key={departement.id}>
                      <label
                        className={cn(
                          'hover:bg-muted/60 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm',
                          !coche && plein && 'cursor-not-allowed opacity-50',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={coche}
                          disabled={!coche && plein}
                          onChange={() => basculer(departement.id)}
                          className="accent-primary size-4"
                        />
                        <span className="min-w-0 flex-1 truncate">{departement.nom}</span>
                        {coche ? (
                          <Check aria-hidden="true" className="text-primary size-3.5" />
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
              {visibles.length === 0 ? (
                <p className="text-muted-foreground px-2 text-sm">{t('aucunResultat')}</p>
              ) : null}
            </fieldset>
            <div className="border-border-soft mt-2 flex items-center justify-between gap-2 border-t pt-2">
              <span className="text-muted-foreground text-xs">
                {plein ? t('limite', { nombre: DEPARTEMENTS_PAR_CALENDRIER }) : null}
              </span>
              <button
                type="button"
                onClick={() => changer([])}
                disabled={choisis.length === 0}
                className="text-primary text-xs font-medium hover:underline disabled:opacity-40"
              >
                {t('effacer')}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {choisisConnus.length > 1 ? (
        <ul className="flex flex-wrap gap-1.5">
          {choisisConnus.map((id) => (
            <li key={id}>
              <span className="bg-primary-surface text-primary-on-surface inline-flex items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5 text-xs font-medium">
                {nomDe.get(id)}
                <button
                  type="button"
                  onClick={() => changer(choisis.filter((c) => c !== id))}
                  aria-label={t('retirer', { nom: nomDe.get(id) ?? '' })}
                  className="hover:bg-primary/15 grid size-4 place-items-center rounded-full"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
