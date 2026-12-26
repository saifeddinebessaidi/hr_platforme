'use client';

import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import {
  ajouterJours,
  aujourdhui,
  borner,
  decalerMois,
  lireDate,
  semainesDuMois,
} from '@/lib/calendrier';
import { dateFr } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Champ de date en français, identique dans tous les navigateurs.
 *
 * Même contrat que `<input type="date">` : `value`, `min`, `max` et
 * `event.target.value` sont en `AAAA-MM-JJ`. On tape la date ou on la choisit
 * dans le calendrier ; une saisie incomplète n'est jamais transmise.
 */

type Props = Omit<React.ComponentProps<'input'>, 'type' | 'ref'>;

const LARGEUR = 304;
const HAUTEUR = 348;
const MOIS = Array.from({ length: 12 }, (_, rang) => String(rang + 1).padStart(2, '0'));

const nomDuMois = (mois: string): string =>
  new Intl.DateTimeFormat('fr', { month: 'long', timeZone: 'UTC' }).format(
    new Date(`2026-${mois}-01T00:00:00Z`),
  );

const jourEnToutesLettres = (iso: string): string =>
  new Intl.DateTimeFormat('fr', { dateStyle: 'full', timeZone: 'UTC' }).format(
    new Date(`${iso}T00:00:00Z`),
  );

export const ChampDate = React.forwardRef<HTMLInputElement, Props>(function ChampDate(
  { className, value, min, max, onChange, onBlur, disabled, readOnly, ...props },
  refExterne,
) {
  const t = useTranslations('champDate');
  const valeur = typeof value === 'string' ? value : '';
  const mini = typeof min === 'string' ? min : undefined;
  const maxi = typeof max === 'string' ? max : undefined;

  const [brouillon, setBrouillon] = React.useState<string | null>(null);
  const [incorrecte, setIncorrecte] = React.useState(false);
  const [ouvert, setOuvert] = React.useState(false);
  const [vue, setVue] = React.useState(valeur);
  const champ = React.useRef<HTMLInputElement | null>(null);
  const bouton = React.useRef<HTMLButtonElement | null>(null);
  React.useImperativeHandle(refExterne, () => champ.current as HTMLInputElement);

  // La valeur a changé hors du champ : ce qui était tapé n'a plus cours.
  if (valeur !== vue) {
    setVue(valeur);
    if (valeur !== '') {
      setBrouillon(null);
      setIncorrecte(false);
    }
  }

  const horsBornes = valeur !== '' && borner(valeur, mini, maxi) !== valeur;
  const messageBornes =
    mini && maxi
      ? t('entre', { min: dateFr(mini), max: dateFr(maxi) })
      : mini
        ? t('apres', { min: dateFr(mini) })
        : t('avant', { max: dateFr(maxi) });
  const message = incorrecte ? t('format') : horsBornes ? messageBornes : '';

  // Bloque l'envoi d'un formulaire natif, comme le ferait `type="date"`.
  React.useEffect(() => {
    const incomplete = brouillon !== null && brouillon !== '' && lireDate(brouillon) === null;
    champ.current?.setCustomValidity(incomplete ? t('format') : message);
  }, [brouillon, message, t]);

  const emettre = (iso: string): void => {
    if (iso === valeur) return;
    const cible = { value: iso, id: props.id ?? '', name: props.name ?? '' };
    onChange?.({ target: cible, currentTarget: cible } as React.ChangeEvent<HTMLInputElement>);
  };

  const fermer = React.useCallback((rendreLeFocus: boolean) => {
    setOuvert(false);
    if (rendreLeFocus) bouton.current?.focus();
  }, []);

  const fige = disabled === true || readOnly === true;

  return (
    <span className={cn('relative block w-full', className)}>
      <input
        {...props}
        ref={champ}
        type="text"
        autoComplete="off"
        placeholder={t('exemple')}
        disabled={disabled}
        readOnly={readOnly}
        value={brouillon ?? dateFr(valeur)}
        aria-invalid={message !== '' || props['aria-invalid'] || undefined}
        className={cn(
          'border-input bg-card placeholder:text-muted-foreground h-10 w-full rounded-md border py-2 pr-10 pl-3 text-sm',
          readOnly && 'bg-muted',
          'disabled:cursor-not-allowed disabled:opacity-60',
          'aria-[invalid=true]:border-destructive',
        )}
        onChange={(evenement) => {
          const texte = evenement.target.value;
          setBrouillon(texte);
          setIncorrecte(false);
          const iso = lireDate(texte);
          if (iso !== null) emettre(iso);
          else if (texte.trim() === '') emettre('');
        }}
        onBlur={(evenement) => {
          onBlur?.(evenement);
          if (brouillon === null) return;
          if (brouillon.trim() === '' || lireDate(brouillon) !== null) setBrouillon(null);
          else {
            // Ce qui est écrit n'est pas une date : l'ancienne valeur ne doit
            // pas partir à sa place.
            setIncorrecte(true);
            emettre('');
          }
        }}
      />
      <button
        ref={bouton}
        type="button"
        disabled={fige}
        aria-label={t('ouvrir')}
        aria-haspopup="dialog"
        aria-expanded={ouvert}
        onClick={() => setOuvert((etat) => !etat)}
        className="text-muted-foreground hover:text-foreground absolute top-0 right-0 grid h-10 w-10 place-items-center rounded-md disabled:opacity-50"
      >
        <CalendarDays aria-hidden="true" className="size-4" />
      </button>
      {message ? (
        <span role="alert" className="text-destructive-on-surface mt-1 block text-xs">
          {message}
        </span>
      ) : null}
      {ouvert ? (
        <Calendrier
          valeur={valeur}
          min={mini}
          max={maxi}
          ancre={bouton}
          onFermer={fermer}
          onChoisir={(iso) => {
            setBrouillon(null);
            setIncorrecte(false);
            emettre(iso);
            fermer(true);
          }}
        />
      ) : null}
    </span>
  );
});

function Calendrier({
  valeur,
  min,
  max,
  ancre,
  onChoisir,
  onFermer,
}: {
  valeur: string;
  min: string | undefined;
  max: string | undefined;
  ancre: React.RefObject<HTMLButtonElement | null>;
  onChoisir: (iso: string) => void;
  onFermer: (rendreLeFocus: boolean) => void;
}): React.JSX.Element {
  const t = useTranslations('champDate');
  const ceJour = aujourdhui();
  const [actif, setActif] = React.useState(() => borner(valeur || ceJour, min, max));
  const [position, setPosition] = React.useState<{ top: number; left: number } | null>(null);
  const panneau = React.useRef<HTMLDivElement | null>(null);
  const suivreLeFocus = React.useRef(true);

  const mois = actif.slice(0, 7);
  const annee = Number(actif.slice(0, 4));
  const premiere = min ? Number(min.slice(0, 4)) : Math.min(1930, annee);
  const derniere = max ? Number(max.slice(0, 4)) : Math.max(Number(ceJour.slice(0, 4)) + 10, annee);
  const permis = (iso: string): boolean => borner(iso, min, max) === iso;

  // `popover` place le calendrier au-dessus de tout, dialogues et tableaux
  // défilants compris, sans le sortir du dialogue qui retient le focus.
  React.useLayoutEffect(() => {
    const placer = (): void => {
      const cadre = ancre.current?.getBoundingClientRect();
      if (!cadre) return;
      const dessous = cadre.bottom + 4;
      setPosition({
        top: Math.max(
          8,
          dessous + HAUTEUR > window.innerHeight && cadre.top > HAUTEUR
            ? cadre.top - HAUTEUR - 4
            : Math.min(dessous, window.innerHeight - HAUTEUR - 8),
        ),
        left: Math.max(8, Math.min(cadre.right - LARGEUR, window.innerWidth - LARGEUR - 8)),
      });
    };
    placer();
    panneau.current?.showPopover?.();
    window.addEventListener('scroll', placer, true);
    window.addEventListener('resize', placer);
    return () => {
      window.removeEventListener('scroll', placer, true);
      window.removeEventListener('resize', placer);
    };
  }, [ancre]);

  React.useEffect(() => {
    if (!suivreLeFocus.current) return;
    panneau.current?.querySelector<HTMLElement>(`[data-jour="${actif}"]`)?.focus();
  }, [actif]);

  React.useEffect(() => {
    const dehors = (evenement: PointerEvent): void => {
      const cible = evenement.target as Node;
      if (!panneau.current?.contains(cible) && !ancre.current?.contains(cible)) onFermer(false);
    };
    // Avant le dialogue qui contient le champ : Échap ferme le calendrier seul.
    const echap = (evenement: KeyboardEvent): void => {
      if (evenement.key !== 'Escape') return;
      evenement.preventDefault();
      evenement.stopImmediatePropagation();
      onFermer(true);
    };
    window.addEventListener('pointerdown', dehors, true);
    window.addEventListener('keydown', echap, true);
    return () => {
      window.removeEventListener('pointerdown', dehors, true);
      window.removeEventListener('keydown', echap, true);
    };
  }, [ancre, onFermer]);

  const aller = (iso: string, avecFocus: boolean): void => {
    suivreLeFocus.current = avecFocus;
    setActif(borner(iso, min, max));
  };

  const auClavier = (evenement: React.KeyboardEvent): void => {
    const rang = (new Date(`${actif}T00:00:00Z`).getUTCDay() + 6) % 7;
    const cibles: Readonly<Record<string, string>> = {
      ArrowLeft: ajouterJours(actif, -1),
      ArrowRight: ajouterJours(actif, 1),
      ArrowUp: ajouterJours(actif, -7),
      ArrowDown: ajouterJours(actif, 7),
      Home: ajouterJours(actif, -rang),
      End: ajouterJours(actif, 6 - rang),
      PageUp: decalerMois(actif, evenement.shiftKey ? -12 : -1),
      PageDown: decalerMois(actif, evenement.shiftKey ? 12 : 1),
    };
    const cible = cibles[evenement.key];
    if (cible === undefined) return;
    evenement.preventDefault();
    aller(cible, true);
  };

  const fleche =
    'hover:bg-muted grid size-9 place-items-center rounded-md disabled:opacity-40 disabled:hover:bg-transparent';
  const liste = 'border-input bg-card h-9 rounded-md border px-1 text-sm capitalize';

  return (
    <div
      ref={panneau}
      popover="manual"
      role="dialog"
      aria-label={t('calendrier')}
      style={{ display: 'block', position: 'fixed', inset: 'auto', width: LARGEUR, ...position }}
      className="border-border-soft bg-card text-foreground shadow-card m-0 rounded-xl border p-3"
    >
      <div className="mb-2 flex items-center justify-between gap-1">
        <button
          type="button"
          aria-label={t('moisPrecedent')}
          disabled={min !== undefined && `${mois}-01` <= min}
          onClick={() => aller(decalerMois(actif, -1), false)}
          className={fleche}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
        </button>
        <div className="flex gap-1">
          <select
            aria-label={t('mois')}
            value={mois.slice(5)}
            onChange={(e) =>
              aller(decalerMois(actif, Number(e.target.value) - Number(mois.slice(5))), false)
            }
            className={liste}
          >
            {MOIS.map((numero) => (
              <option key={numero} value={numero}>
                {nomDuMois(numero)}
              </option>
            ))}
          </select>
          <select
            aria-label={t('annee')}
            value={annee}
            onChange={(e) =>
              aller(decalerMois(actif, (Number(e.target.value) - annee) * 12), false)
            }
            className={liste}
          >
            {Array.from({ length: derniere - premiere + 1 }, (_, rang) => derniere - rang).map(
              (valeurAnnee) => (
                <option key={valeurAnnee} value={valeurAnnee}>
                  {valeurAnnee}
                </option>
              ),
            )}
          </select>
        </div>
        <button
          type="button"
          aria-label={t('moisSuivant')}
          disabled={max !== undefined && decalerMois(`${mois}-01`, 1) > max}
          onClick={() => aller(decalerMois(actif, 1), false)}
          className={fleche}
        >
          <ChevronRight aria-hidden="true" className="size-4" />
        </button>
      </div>

      <table className="w-full text-center text-sm" onKeyDown={auClavier}>
        <thead>
          <tr>
            {(['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'] as const).map((jour) => (
              <th key={jour} scope="col" className="text-muted-foreground h-8 text-xs font-medium">
                {t(`jours.${jour}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {semainesDuMois(mois).map((semaine) => (
            <tr key={semaine[0]}>
              {semaine.map((iso) => (
                <td key={iso} className="p-0">
                  {iso.startsWith(mois) ? (
                    <button
                      type="button"
                      data-jour={iso}
                      tabIndex={iso === actif ? 0 : -1}
                      disabled={!permis(iso)}
                      aria-label={jourEnToutesLettres(iso)}
                      aria-pressed={iso === valeur}
                      aria-current={iso === ceJour ? 'date' : undefined}
                      onClick={() => onChoisir(iso)}
                      className={cn(
                        'size-9 rounded-md disabled:opacity-30',
                        iso === valeur
                          ? 'bg-primary text-primary-foreground font-semibold'
                          : 'enabled:hover:bg-muted',
                        iso === ceJour && iso !== valeur ? 'ring-primary ring-1' : null,
                      )}
                    >
                      {Number(iso.slice(8))}
                    </button>
                  ) : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-2 flex justify-between text-sm">
        <button
          type="button"
          disabled={!permis(ceJour)}
          onClick={() => onChoisir(ceJour)}
          className="text-primary rounded px-2 py-1 font-medium hover:underline disabled:opacity-40"
        >
          {t('aujourdhui')}
        </button>
        <button
          type="button"
          onClick={() => onChoisir('')}
          className="text-muted-foreground rounded px-2 py-1 hover:underline"
        >
          {t('effacer')}
        </button>
      </div>
    </div>
  );
}
