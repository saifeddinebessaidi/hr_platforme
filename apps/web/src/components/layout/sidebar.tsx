'use client';

import { navigationPour, type EntreeNavigation } from '@hrp/shared';
import {
  BarChart3,
  Bell,
  Briefcase,
  CalendarCheck,
  CalendarDays,
  ClipboardCheck,
  FileCheck2,
  Coins,
  FileText,
  Flag,
  GitBranch,
  LayoutDashboard,
  ListTodo,
  KeyRound,
  Lock,
  Megaphone,
  Scale,
  BadgeCheck,
  ScrollText,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  User,
  UserCog,
  Users,
  Wallet,
  type LucideIcon,
  FileSpreadsheet,
  Plug,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type * as React from 'react';
import { useContexteUtilisateur } from '@/components/layout/contexte-utilisateur';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/**
 * Navigation principale, **dérivée des permissions** (HRP-031).
 *
 * Les entrées et leur permission vivent dans `@hrp/shared` : c'est le même
 * descripteur que la suite d'intégration de l'API parcourt pour vérifier
 * qu'une entrée masquée est bien refusée côté serveur (`CA-4`). Ce composant
 * ne décide de rien — il affiche ce que `navigationPour` lui rend.
 *
 * L'icône, elle, reste ici : `lucide-react` est une dépendance du web, et le
 * paquet partagé n'a pas à savoir à quoi ressemble un menu.
 */

/** Icône par entrée. Le type garantit qu'aucune entrée ne reste sans icône. */
export const ICONES: Record<string, LucideIcon> = {
  tableauDeBord: LayoutDashboard,
  monEspace: User,
  notifications: Bell,
  employes: Users,
  employesChangements: FileCheck2,
  pilotageActions: ListTodo,
  conges: CalendarDays,
  performance: Target,
  rapports: BarChart3,
  parametres: Settings,
  parametresConges: SlidersHorizontal,
  parametresRoles: ShieldCheck,
  journalAudit: ScrollText,
  congesEquipe: CalendarCheck,
  performanceEquipe: ClipboardCheck,
  performanceCampagnes: Megaphone,
  performanceValidations: BadgeCheck,
  performanceCalibration: Scale,
  performanceMesCalibrations: Scale,
  postes: Briefcase,
  postesOuverts: Briefcase,
  primesEquipe: Coins,
  primesValidation: Coins,
  primesApprobation: Wallet,
  mesPrimes: Wallet,
  mesObjectifs: Flag,
  parametresUtilisateurs: UserCog,
  parametresWorkflows: GitBranch,
  parametresEvaluations: ClipboardCheck,
  parametresFichesPoste: FileText,
  parametresMobilite: Briefcase,
  parametresPrimes: Coins,
  parametresConfidentialite: Lock,
  parametresSso: KeyRound,
  parametresIntegrations: Plug,
  exportPaie: FileSpreadsheet,
};

/**
 * Rangement visuel des entrées en groupes.
 *
 * Ce n'est **pas** un droit : les entrées restent celles que `navigationPour`
 * rend, dans son ordre ; le groupe ne fait que les ranger sous un titre. Une
 * entrée ajoutée demain sans groupe tombe dans « Mon travail » plutôt que de
 * disparaître — un menu qui perd une entrée ment autant qu'un menu qui en
 * invente une.
 */
const GROUPES = ['travail', 'equipe', 'pilotage', 'configuration'] as const;
type Groupe = (typeof GROUPES)[number];

/**
 * Les entrées qui vivent dans l'**en-tête** et non dans la barre latérale :
 * les notifications ont leur pastille, la configuration son menu derrière
 * l'icône d'engrenage (`MenuParametres`). Elles restent des entrées de
 * `navigationPour` — même permission, même refus serveur ; seul l'endroit
 * où on les montre change.
 */
export const ENTREES_EN_TETE: ReadonlySet<string> = new Set(['notifications']);

/** Groupes rendus dans la barre latérale ; la configuration est dans l'en-tête. */
const GROUPES_LATERAUX: readonly Groupe[] = GROUPES.filter((g) => g !== 'configuration');

const GROUPE_PAR_ENTREE: Readonly<Record<string, Groupe>> = {
  employes: 'equipe',
  employesChangements: 'pilotage',
  pilotageActions: 'pilotage',
  congesEquipe: 'equipe',
  performanceEquipe: 'equipe',
  primesEquipe: 'equipe',
  performanceCampagnes: 'pilotage',
  performanceValidations: 'equipe',
  performanceCalibration: 'pilotage',
  performanceMesCalibrations: 'equipe',
  postes: 'pilotage',
  primesValidation: 'pilotage',
  primesApprobation: 'pilotage',
  rapports: 'pilotage',
  parametres: 'configuration',
  journalAudit: 'configuration',
};

export function groupeDe(entree: EntreeNavigation): Groupe {
  return (
    GROUPE_PAR_ENTREE[entree.id] ??
    (entree.id.startsWith('parametres') ? 'configuration' : 'travail')
  );
}

export interface SidebarProps {
  /** Fermeture après navigation, utilisée par la version repliée sur mobile. */
  onNavigate?: (() => void) | undefined;
}

export function SidebarNav({ onNavigate }: SidebarProps): React.JSX.Element {
  const t = useTranslations('navigation');
  const pathname = usePathname();
  const { contexte, chargement } = useContexteUtilisateur();

  // Tant que le contexte n'est pas là, **rien** : afficher le menu complet
  // puis en retirer la moitié donnerait à voir, une fraction de seconde, des
  // écrans auxquels l'utilisateur n'a pas droit. Ce n'est pas une faille — le
  // serveur refuse — mais c'est une promesse qu'on ne tient pas.
  if (chargement) {
    return (
      <nav aria-label={t('principale')} className="space-y-1 p-3" aria-busy="true">
        {[0, 1, 2, 3].map((rang) => (
          <Skeleton key={rang} className="h-9 w-full" />
        ))}
      </nav>
    );
  }

  // Contexte illisible : un menu vide, jamais un menu inventé. L'écran
  // demandé affichera sa propre erreur.
  if (!contexte) {
    return <nav aria-label={t('principale')} className="p-3" />;
  }

  const entrees = navigationPour(Object.keys(contexte.permissions)).filter(
    (entree) => !ENTREES_EN_TETE.has(entree.id),
  );
  const courante = entreeCourante(entrees, pathname);

  return (
    <nav aria-label={t('principale')} className="space-y-5 p-3">
      {GROUPES_LATERAUX.map((groupe) => {
        const membres = entrees.filter((entree) => groupeDe(entree) === groupe);
        if (membres.length === 0) return null;
        return (
          <div key={groupe} className="space-y-1">
            <p
              id={`menu-groupe-${groupe}`}
              className="text-muted-foreground px-3 text-[0.6875rem] font-semibold tracking-wider uppercase"
            >
              {t(`groupes.${groupe}`)}
            </p>
            <ul aria-labelledby={`menu-groupe-${groupe}`} className="space-y-0.5">
              {membres.map((entree) => (
                <EntreeMenu
                  key={entree.id}
                  entree={entree}
                  actif={entree.id === courante?.id}
                  libelle={t(entree.labelKey)}
                  onNavigate={onNavigate}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function EntreeMenu({
  entree,
  actif,
  libelle,
  onNavigate,
}: {
  entree: EntreeNavigation;
  actif: boolean;
  libelle: string;
  onNavigate?: (() => void) | undefined;
}): React.JSX.Element {
  const Icone = ICONES[entree.id] ?? LayoutDashboard;

  return (
    <li>
      <Link
        href={entree.href as never}
        {...(onNavigate ? { onClick: onNavigate } : {})}
        {...(actif ? { 'aria-current': 'page' as const } : {})}
        className={cn(
          'group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
          actif
            ? 'bg-primary-surface text-primary-on-surface font-semibold'
            : 'text-sidebar-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        {actif ? (
          <span
            aria-hidden="true"
            className="bg-primary absolute inset-y-1.5 -left-3 w-1 rounded-r-full"
          />
        ) : null}
        <Icone
          aria-hidden="true"
          className={cn(
            'size-4 shrink-0',
            actif ? 'text-primary-on-surface' : 'text-muted-foreground group-hover:text-foreground',
          )}
        />
        {libelle}
      </Link>
    </li>
  );
}

/**
 * Entrée courante : la correspondance la **plus longue**, jamais toutes les
 * correspondances.
 *
 * `/parametres/conges` commence par `/parametres` : marquer chaque préfixe
 * allumerait deux entrées à la fois, et un lecteur d'écran annoncerait deux
 * « page courante » dans le même menu. Le préfixe est aussi suivi d'un `/`,
 * sans quoi `/parametres` s'allumerait sur `/parametres-avances`.
 */
function entreeCourante(
  entrees: readonly EntreeNavigation[],
  pathname: string,
): EntreeNavigation | undefined {
  return entrees
    .filter((entree) => pathname === entree.href || pathname.startsWith(`${entree.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
}
