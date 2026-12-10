'use client';

import { ENFANTS_AVANT_REPLI, estSurLeChemin, type NoeudArbre } from '@hrp/shared';
import { ChevronDown, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

/**
 * Organigramme en **arbre de cartes**, de haut en bas — affichage par défaut
 * de la vue arbre.
 *
 * **Même état, même données que la liste** (`HRP-050` à `HRP-054`) : dépliage
 * dans l'URL, branches chargées à la demande, fratries repliées au-delà de
 * dix, chemin de la personne cherchée. Ce composant ne charge rien et ne
 * décide rien : il **dessine** ce que `ArbreOrganigramme` a déjà résolu, si
 * bien que basculer d'un affichage à l'autre ne change ni la population ni ce
 * qui est ouvert.
 *
 * **Seules les branches ouvertes existent dans le DOM** : une carte repliée ne
 * rend pas ses enfants, et une fratrie large s'arrête à dix cartes suivies
 * d'une carte « voir les N autres ». C'est ce qui tient à deux mille dossiers
 * sans fenêtrage — on ne déplie jamais deux mille cartes à la fois.
 *
 * **L'accessibilité n'est pas sacrifiée, elle est déplacée** : ici chaque
 * carte se parcourt à la tabulation, ce qui reste praticable sur les branches
 * ouvertes ; la liste, motif ARIA `tree` à un seul arrêt (`HRP-054`), demeure
 * l'alternative pour le clavier et le lecteur d'écran, et la zone le dit par
 * `aria-describedby`.
 *
 * Les traits de liaison sont des éléments `aria-hidden` : ils dessinent la
 * hiérarchie que l'imbrication des listes dit déjà.
 */

/** Clé de la « fratrie » des racines dans `fratriesEntieres`. */
export const CLE_RACINES = 'racines';

interface Props {
  racines: readonly NoeudArbre[];
  ouverts: ReadonlySet<string>;
  branches: Readonly<Record<string, readonly NoeudArbre[]>>;
  fratriesEntieres: ReadonlySet<string>;
  onBasculer: (noeud: NoeudArbre) => Promise<void>;
  onToutMontrer: (parentId: string) => void;
  peutOuvrirLaFiche: boolean;
  chemin: readonly string[];
  cible: string;
  zoom: number;
  departements: ReadonlyMap<string, string>;
  hauteur: string;
}

export function ArbreCartes(props: Props): React.JSX.Element {
  const t = useTranslations('organigramme');
  const aideId = React.useId();
  const zone = React.useRef<HTMLDivElement | null>(null);

  // La personne cherchée est amenée à l'écran : dans un arbre large, elle
  // serait sinon dépliée hors de vue.
  React.useEffect(() => {
    if (props.cible === '') return;
    zone.current
      ?.querySelector<HTMLElement>('[aria-current="true"]')
      ?.scrollIntoView?.({ block: 'center', inline: 'center' });
  }, [props.cible]);

  return (
    <div className="space-y-2">
      <p id={aideId} className="text-muted-foreground text-sm">
        {t('cartes.aide')}
      </p>
      <div
        ref={zone}
        // Le défilement horizontal reste **dans** la zone : la page ne défile
        // jamais de côté.
        className="border-border bg-muted/20 overflow-auto rounded-md border p-4"
        style={{ height: props.hauteur, fontSize: `${String(props.zoom)}%` }}
      >
        <Fratrie
          {...props}
          noeuds={props.racines}
          parentId={CLE_RACINES}
          chemin={props.chemin}
          ascendants={new Set()}
          racine
          aideId={aideId}
        />
      </div>
    </div>
  );
}

function Fratrie({
  noeuds,
  parentId,
  ascendants,
  racine = false,
  aideId,
  ...props
}: Props & {
  noeuds: readonly NoeudArbre[];
  parentId: string;
  /** Chemin descendu : des données cycliques ne font pas tourner le rendu. */
  ascendants: ReadonlySet<string>;
  racine?: boolean;
  aideId?: string;
}): React.JSX.Element {
  const t = useTranslations('organigramme');
  const sansCycle = noeuds.filter((noeud) => !ascendants.has(noeud.id));
  const visibles = props.fratriesEntieres.has(parentId)
    ? sansCycle
    : sansCycle.slice(0, ENFANTS_AVANT_REPLI);
  const caches = sansCycle.length - visibles.length;
  const total = visibles.length + (caches > 0 ? 1 : 0);

  return (
    <ul
      className={
        racine
          ? 'mx-auto flex w-max min-w-full justify-center gap-4'
          : 'flex w-max justify-center gap-4'
      }
      {...(racine ? { 'aria-label': t('titre'), 'aria-describedby': aideId } : {})}
    >
      {visibles.map((noeud, index) => (
        <li key={noeud.id} className="relative flex flex-col items-center">
          {racine ? null : <Liaison premier={index === 0} dernier={index === total - 1} />}
          <Branche {...props} noeud={noeud} ascendants={ascendants} />
        </li>
      ))}
      {caches > 0 ? (
        <li className="relative flex flex-col items-center">
          {racine ? null : <Liaison premier={visibles.length === 0} dernier />}
          <button
            type="button"
            className="border-border bg-card text-primary hover:bg-muted rounded-lg border border-dashed px-4 py-3 text-sm underline"
            style={{ width: '14em' }}
            onClick={() => {
              props.onToutMontrer(parentId);
            }}
          >
            {t('voirLeReste', { nombre: caches })}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/** Les traits qui relient une carte à sa fratrie et à son manager. */
function Liaison({ premier, dernier }: { premier: boolean; dernier: boolean }): React.JSX.Element {
  return (
    <span aria-hidden="true" className="block h-4 w-full">
      {premier ? null : (
        <span className="bg-border absolute top-0 left-0 h-px w-[calc(50%+0.5rem)] -translate-x-2" />
      )}
      {dernier ? null : (
        <span className="bg-border absolute top-0 right-0 h-px w-[calc(50%+0.5rem)] translate-x-2" />
      )}
      <span className="bg-border absolute top-0 left-1/2 h-4 w-px" />
    </span>
  );
}

function Branche({
  noeud,
  ascendants,
  ...props
}: Props & { noeud: NoeudArbre; ascendants: ReadonlySet<string> }): React.JSX.Element {
  const ouvert = props.ouverts.has(noeud.id);
  const enfants = noeud.enfants.length > 0 ? noeud.enfants : (props.branches[noeud.id] ?? []);

  return (
    <>
      <Carte {...props} noeud={noeud} ouvert={ouvert} />
      {ouvert && enfants.length > 0 ? (
        <>
          <span aria-hidden="true" className="bg-border block h-4 w-px" />
          <Fratrie
            {...props}
            noeuds={enfants}
            parentId={noeud.id}
            ascendants={new Set([...ascendants, noeud.id])}
          />
        </>
      ) : null}
    </>
  );
}

/** Initiales du prénom et du nom, pour l'avatar. */
export function initiales(prenom: string, nom: string): string {
  return `${prenom.trim().charAt(0)}${nom.trim().charAt(0)}`.toUpperCase();
}

function Carte({
  noeud,
  ouvert,
  peutOuvrirLaFiche,
  onBasculer,
  chemin,
  cible,
  departements,
}: Props & { noeud: NoeudArbre; ouvert: boolean }): React.JSX.Element {
  const t = useTranslations('organigramme');
  const nomComplet = `${noeud.prenom} ${noeud.nom}`;
  const depliable = noeud.nombreEnfants > 0;
  const estCible = noeud.id === cible;
  const estSurLaChaine = !estCible && estSurLeChemin(noeud.id, chemin);
  // Tout dossier a un département (`HRP-036`) : un nom absent veut dire que la
  // liste n'est pas lisible ici, et la carte se tait plutôt que d'inventer.
  const departement = departements.get(noeud.departementId);

  const cadre = estCible
    ? 'border-primary ring-primary/30 ring-2'
    : estSurLaChaine
      ? 'border-primary/60'
      : 'border-border';

  return (
    <article
      aria-label={nomComplet}
      {...(estCible ? { 'aria-current': 'true' as const } : {})}
      className={`bg-card text-card-foreground shadow-card relative flex flex-col gap-2 rounded-lg border p-3 text-sm ${cadre}`}
      style={{ width: '14em' }}
    >
      <div className="flex items-start gap-2">
        <span
          aria-hidden="true"
          className="bg-primary/10 text-primary flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
        >
          {initiales(noeud.prenom, noeud.nom)}
        </span>
        <div className="min-w-0 flex-1">
          {peutOuvrirLaFiche ? (
            <Link
              href={`/employes/${noeud.id}`}
              className="text-primary block truncate font-medium underline"
            >
              {nomComplet}
            </Link>
          ) : (
            <span className="block truncate font-medium">{nomComplet}</span>
          )}
          <span className="text-muted-foreground block truncate">{noeud.poste}</span>
          {departement ? (
            <span className="text-muted-foreground block truncate text-xs">{departement}</span>
          ) : null}
        </div>
      </div>

      {/* Rien ne tient à la seule couleur (`HRP-054`, CA-5). */}
      {estCible ? (
        <span className="border-primary text-primary self-start rounded-full border px-2 text-xs">
          {t('marqueurCible')}
        </span>
      ) : null}
      {estSurLaChaine ? <span className="sr-only">{t('marqueurChemin')}</span> : null}

      {depliable ? (
        <button
          type="button"
          aria-expanded={ouvert}
          aria-label={t(ouvert ? 'replier' : 'deplier', { nom: nomComplet })}
          className="text-muted-foreground hover:bg-muted flex items-center gap-1 self-start rounded-full border px-2 py-0.5 text-xs"
          onClick={() => {
            void onBasculer(noeud);
          }}
        >
          {ouvert ? (
            <ChevronDown aria-hidden="true" className="size-3" />
          ) : (
            <ChevronRight aria-hidden="true" className="size-3" />
          )}
          {t('collaborateurs', { nombre: noeud.nombreEnfants })}
        </button>
      ) : null}
    </article>
  );
}
