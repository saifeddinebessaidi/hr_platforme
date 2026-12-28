'use client';

import { Check } from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

/**
 * Liste déroulante : un vrai `<select>`, dont la **liste est dessinée par la page**.
 *
 * La fenêtre d'options du navigateur est une surface du système : sur certains
 * postes elle s'ouvre hors de vue ou sous le pointeur, et relâcher le clic y
 * choisit une ligne qu'on n'a pas vue. Le contrôle, sa valeur et son
 * `onChange` restent ceux du `<select>` — aucun appelant ne change. Au doigt,
 * la roue du téléphone est conservée.
 */

const HAUTEUR_MAX = 288;
const MARGE = 8;

interface Ligne {
  texte: string;
  inactive: boolean;
  /** Pastille montrée devant le texte : `data-couleur` sur l'`<option>`. */
  couleur: string | undefined;
}

const lignesDe = (select: HTMLSelectElement): Ligne[] =>
  Array.from(select.options, (option) => ({
    texte: option.text,
    inactive: option.disabled,
    couleur: option.dataset['couleur'],
  }));

const sansAccent = (texte: string): string =>
  texte
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('fr');

/** La prochaine ligne choisissable dans un sens, ou celle de départ. */
function voisine(lignes: readonly Ligne[], depart: number, pas: 1 | -1): number {
  for (let rang = depart + pas; rang >= 0 && rang < lignes.length; rang += pas) {
    if (!lignes[rang]?.inactive) return rang;
  }
  return Math.min(Math.max(depart, 0), lignes.length - 1);
}

export const Select = React.forwardRef<HTMLSelectElement, React.ComponentProps<'select'>>(
  function Select(
    { className, onChange, onMouseDown, onKeyDown, onBlur, children, ...props },
    refExterne,
  ) {
    const champ = React.useRef<HTMLSelectElement | null>(null);
    React.useImperativeHandle(refExterne, () => champ.current as HTMLSelectElement);
    const [ouvert, setOuvert] = React.useState(false);
    const [lignes, setLignes] = React.useState<readonly Ligne[]>([]);
    const [actif, setActif] = React.useState(0);
    const frappe = React.useRef({ texte: '', a: 0 });
    const listeId = React.useId();

    const visible = ouvert && props.disabled !== true;

    // Les options peuvent arriver du serveur pendant que la liste est ouverte.
    React.useLayoutEffect(() => {
      if (visible && champ.current) setLignes(lignesDe(champ.current));
    }, [visible, children]);

    const fermer = React.useCallback(() => setOuvert(false), []);

    const ouvrir = (select: HTMLSelectElement): void => {
      frappe.current = { texte: '', a: 0 };
      setLignes(lignesDe(select));
      setActif(Math.max(select.selectedIndex, 0));
      setOuvert(true);
    };

    const choisir = (rang: number): void => {
      const select = champ.current;
      if (!select || !select.options[rang] || select.options[rang].disabled) return;
      setOuvert(false);
      select.focus();
      if (select.selectedIndex === rang) return;
      select.selectedIndex = rang;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const chercher = (lettre: string): void => {
      const maintenant = Date.now();
      const suite = maintenant - frappe.current.a < 800 ? frappe.current.texte : '';
      const texte = suite + sansAccent(lettre);
      frappe.current = { texte, a: maintenant };
      const rang = lignes.findIndex((l) => !l.inactive && sansAccent(l.texte).startsWith(texte));
      if (rang >= 0) setActif(rang);
    };

    const auClavier = (evenement: React.KeyboardEvent<HTMLSelectElement>): void => {
      onKeyDown?.(evenement);
      if (evenement.defaultPrevented || props.multiple) return;
      const { key } = evenement;

      if (!visible) {
        if (key !== ' ' && key !== 'Enter' && key !== 'ArrowDown' && key !== 'ArrowUp') return;
        evenement.preventDefault();
        ouvrir(evenement.currentTarget);
        return;
      }
      if (key === 'Tab') {
        fermer();
        return;
      }
      const cherche = frappe.current.texte !== '' && Date.now() - frappe.current.a < 800;
      if (key === 'Enter' || (key === ' ' && !cherche)) choisir(actif);
      else if (key === 'ArrowDown') setActif(voisine(lignes, actif, 1));
      else if (key === 'ArrowUp') setActif(voisine(lignes, actif, -1));
      else if (key === 'Home') setActif(voisine(lignes, -1, 1));
      else if (key === 'End') setActif(voisine(lignes, lignes.length, -1));
      else if (key.length === 1 && !evenement.ctrlKey && !evenement.metaKey && !evenement.altKey)
        chercher(key);
      else return;
      evenement.preventDefault();
      evenement.stopPropagation();
    };

    return (
      <>
        <select
          {...props}
          ref={champ}
          className={cn(
            'border-input bg-card flex h-10 w-full rounded-md border px-3 text-sm',
            'disabled:cursor-not-allowed disabled:opacity-60',
            'aria-[invalid=true]:border-destructive',
            className,
          )}
          {...(visible
            ? {
                'aria-expanded': true,
                'aria-controls': listeId,
                'aria-activedescendant': `${listeId}-${actif}`,
              }
            : {})}
          onChange={(evenement) => {
            fermer();
            onChange?.(evenement);
          }}
          onBlur={(evenement) => {
            fermer();
            onBlur?.(evenement);
          }}
          onKeyDown={auClavier}
          onMouseDown={(evenement) => {
            onMouseDown?.(evenement);
            if (evenement.defaultPrevented || evenement.button !== 0 || props.multiple) return;
            if (window.matchMedia('(pointer: coarse)').matches) return;
            evenement.preventDefault();
            evenement.currentTarget.focus();
            if (visible) fermer();
            else ouvrir(evenement.currentTarget);
          }}
        >
          {children}
        </select>
        {visible ? (
          <Liste
            id={listeId}
            ancre={champ}
            lignes={lignes}
            actif={actif}
            onActiver={setActif}
            onChoisir={choisir}
            onFermer={fermer}
          />
        ) : null}
      </>
    );
  },
);

function Liste({
  id,
  ancre,
  lignes,
  actif,
  onActiver,
  onChoisir,
  onFermer,
}: {
  id: string;
  ancre: React.RefObject<HTMLSelectElement | null>;
  lignes: readonly Ligne[];
  actif: number;
  onActiver: (rang: number) => void;
  onChoisir: (rang: number) => void;
  onFermer: () => void;
}): React.JSX.Element {
  const panneau = React.useRef<HTMLUListElement | null>(null);
  const [position, setPosition] = React.useState<React.CSSProperties>({});
  // Hors du flux, pour ne décaler aucun formulaire ; mais dans le calendrier
  // qui la contient, sans quoi celui-ci se croirait quitté.
  const [hote] = React.useState(
    () => ancre.current?.closest<HTMLElement>('[popover]') ?? document.body,
  );

  // `popover` place la liste au-dessus de tout, dialogues compris.
  React.useLayoutEffect(() => {
    const placer = (): void => {
      const cadre = ancre.current?.getBoundingClientRect();
      if (!cadre) return;
      const dessous = window.innerHeight - cadre.bottom - MARGE - 4;
      const dessus = cadre.top - MARGE - 4;
      const enHaut = dessous < Math.min(HAUTEUR_MAX, panneau.current?.scrollHeight ?? 0);
      const versLeHaut = enHaut && dessus > dessous;
      setPosition({
        ...(versLeHaut
          ? { top: 'auto', bottom: window.innerHeight - cadre.top + 4 }
          : { top: cadre.bottom + 4, bottom: 'auto' }),
        left: Math.max(
          MARGE,
          Math.min(
            cadre.left,
            window.innerWidth - (panneau.current?.offsetWidth ?? cadre.width) - MARGE,
          ),
        ),
        right: 'auto',
        minWidth: cadre.width,
        maxHeight: Math.min(HAUTEUR_MAX, versLeHaut ? dessus : dessous),
      });
    };
    const auDefilement = (evenement: Event): void => {
      if (evenement.target !== panneau.current) placer();
    };
    const liste = panneau.current;
    // Un dialogue modal annule la molette partout hors de lui (écouteur posé
    // sur `document`) : la liste garde la sienne.
    const garder = (evenement: Event): void => evenement.stopPropagation();
    liste?.addEventListener('wheel', garder, { passive: true });
    liste?.addEventListener('touchmove', garder, { passive: true });
    liste?.showPopover?.();
    placer();
    window.addEventListener('scroll', auDefilement, true);
    window.addEventListener('resize', placer);
    return () => {
      liste?.removeEventListener('wheel', garder);
      liste?.removeEventListener('touchmove', garder);
      window.removeEventListener('scroll', auDefilement, true);
      window.removeEventListener('resize', placer);
    };
  }, [ancre, lignes.length]);

  React.useEffect(() => {
    panneau.current?.children[actif]?.scrollIntoView?.({ block: 'nearest' });
  }, [actif, position.maxHeight]);

  React.useEffect(() => {
    const dehors = (evenement: PointerEvent): void => {
      const cible = evenement.target as Node;
      if (!panneau.current?.contains(cible) && !ancre.current?.contains(cible)) onFermer();
    };
    // Avant le dialogue qui contient le champ : Échap ferme la liste seule.
    const echap = (evenement: KeyboardEvent): void => {
      if (evenement.key !== 'Escape') return;
      evenement.preventDefault();
      evenement.stopImmediatePropagation();
      onFermer();
    };
    window.addEventListener('pointerdown', dehors, true);
    window.addEventListener('keydown', echap, true);
    return () => {
      window.removeEventListener('pointerdown', dehors, true);
      window.removeEventListener('keydown', echap, true);
    };
  }, [ancre, onFermer]);

  const choisie = ancre.current?.selectedIndex ?? -1;

  return createPortal(
    <ul
      ref={panneau}
      id={id}
      role="listbox"
      popover="manual"
      aria-label={ancre.current?.labels[0]?.textContent ?? ancre.current?.ariaLabel ?? undefined}
      style={{
        display: 'block',
        position: 'fixed',
        // Un dialogue modal coupe le pointeur sur tout ce qui n'est pas lui.
        pointerEvents: 'auto',
        maxWidth: `calc(100vw - ${MARGE * 2}px)`,
        ...position,
      }}
      className="border-border-soft bg-card text-foreground shadow-card m-0 overflow-y-auto overscroll-contain rounded-lg border p-1 text-sm"
      // Le focus reste sur le champ : c'est lui qu'on annonce et qu'on quitte.
      onMouseDown={(evenement) => evenement.preventDefault()}
    >
      {lignes.map((ligne, rang) => (
        <li
          key={rang}
          id={`${id}-${rang}`}
          role="option"
          aria-selected={rang === choisie}
          aria-disabled={ligne.inactive || undefined}
          onMouseMove={() => {
            if (!ligne.inactive && rang !== actif) onActiver(rang);
          }}
          onClick={(evenement) => {
            evenement.stopPropagation();
            onChoisir(rang);
          }}
          className={cn(
            'flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5',
            rang === actif && 'bg-muted',
            rang === choisie && 'font-medium',
            ligne.inactive && 'cursor-not-allowed opacity-50',
          )}
        >
          <span className="flex min-w-0 items-center gap-2 break-words">
            {ligne.couleur ? (
              <span
                aria-hidden="true"
                className="size-4 shrink-0 rounded-[3px]"
                style={{ backgroundColor: ligne.couleur }}
              />
            ) : null}
            {ligne.texte}
          </span>
          {rang === choisie ? (
            <Check aria-hidden="true" className="text-primary size-4 shrink-0" />
          ) : null}
        </li>
      ))}
    </ul>,
    hote,
  );
}
