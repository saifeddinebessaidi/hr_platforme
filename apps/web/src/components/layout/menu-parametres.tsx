'use client';

import { navigationPour } from '@hrp/shared';
import { LayoutDashboard, Settings } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as React from 'react';
import { useContexteUtilisateur } from '@/components/layout/contexte-utilisateur';
import { ICONES, groupeDe } from '@/components/layout/sidebar';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Menu de configuration, derrière l'icône d'engrenage de l'en-tête.
 *
 * Ses entrées sont **celles de `navigationPour`** rangées dans le groupe
 * « configuration » : la permission décide, ce composant ne fait que les
 * montrer ailleurs que dans la barre latérale (`HRP-031`). Sans aucune
 * entrée de configuration, l'icône n'est pas rendue — un menu qui s'ouvre sur
 * rien se lit comme une panne.
 *
 * Motif « bouton de divulgation » plutôt que `role="menu"` : ce sont des
 * liens, parcourus à la tabulation, et Échap referme en rendant le focus au
 * bouton.
 */
export function MenuParametres(): React.JSX.Element | null {
  const t = useTranslations('navigation');
  const { contexte } = useContexteUtilisateur();
  const pathname = usePathname();
  const [ouvert, setOuvert] = React.useState(false);
  const racine = React.useRef<HTMLDivElement>(null);
  const bouton = React.useRef<HTMLButtonElement>(null);
  const id = React.useId();

  React.useEffect(() => {
    if (!ouvert) return;
    const auClic = (evenement: MouseEvent): void => {
      if (!racine.current?.contains(evenement.target as Node)) setOuvert(false);
    };
    const auClavier = (evenement: KeyboardEvent): void => {
      if (evenement.key === 'Escape') {
        setOuvert(false);
        bouton.current?.focus();
      }
    };
    document.addEventListener('mousedown', auClic);
    document.addEventListener('keydown', auClavier);
    return () => {
      document.removeEventListener('mousedown', auClic);
      document.removeEventListener('keydown', auClavier);
    };
  }, [ouvert]);

  if (!contexte) return null;
  const entrees = navigationPour(Object.keys(contexte.permissions)).filter(
    (entree) => groupeDe(entree) === 'configuration',
  );
  if (entrees.length === 0) return null;

  const actif = entrees.some(
    (entree) => pathname === entree.href || pathname.startsWith(`${entree.href}/`),
  );

  return (
    <div ref={racine} className="relative">
      <Button
        ref={bouton}
        variant="ghost"
        size="icon"
        aria-expanded={ouvert}
        aria-controls={id}
        aria-label={t('parametres')}
        title={t('parametres')}
        className={cn(actif && 'bg-primary-surface text-primary-on-surface')}
        onClick={() => setOuvert((valeur) => !valeur)}
      >
        <Settings aria-hidden="true" />
      </Button>

      {ouvert ? (
        <nav
          id={id}
          aria-label={t('groupes.configuration')}
          className="bg-card shadow-card border-border-soft absolute right-0 z-50 mt-2 w-72 rounded-xl border p-2"
        >
          <p className="text-muted-foreground px-3 pt-1 pb-2 text-[0.6875rem] font-semibold tracking-wider uppercase">
            {t('groupes.configuration')}
          </p>
          <ul className="space-y-0.5">
            {entrees.map((entree) => {
              const Icone = ICONES[entree.id] ?? LayoutDashboard;
              const courante = pathname === entree.href;
              return (
                <li key={entree.id}>
                  <Link
                    href={entree.href as never}
                    onClick={() => setOuvert(false)}
                    {...(courante ? { 'aria-current': 'page' as const } : {})}
                    className={cn(
                      'flex items-center gap-3 rounded-lg px-3 py-2 text-sm',
                      courante
                        ? 'bg-primary-surface text-primary-on-surface font-semibold'
                        : 'hover:bg-muted',
                    )}
                  >
                    <Icone aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
                    {t(entree.labelKey)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}
