'use client';

import {
  cleLibelle,
  type DepartementFiche,
  type EffectifDepartement,
  type EquipeFiche,
  type RoleRhFiche,
  type StructureStatut,
} from '@hrp/shared';
import { Building2, IdCard, UsersRound, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ErrorBanner } from '@/components/common/error-banner';
import { LoadingState } from '@/components/common/loading-state';
import { SelecteurAjout } from '@/components/common/selecteur-ajout';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { cheminListe, useActions, useListe } from './commun';
import { BandeauActions, BoutonsDeLigne } from './elements';
import { DEPARTEMENTS_PROPOSES, equipesProposees, rolesProposes } from './suggestions';

/**
 * Onglet « Départements » de `CFG-SET-001` : trois niveaux en trois colonnes,
 * **Département → Équipe → Rôle RH**.
 *
 * Choisir une ligne ouvre la colonne suivante. L'ajout se fait par une liste
 * de propositions dont on retire ce qui existe déjà — archivés compris, que le
 * serveur refuse aussi : on réactive, on ne recrée pas.
 */

type Niveau = 'departements' | 'equipes' | 'roles-rh';

interface Ligne {
  id: string;
  code: string;
  nom: string;
  statut: StructureStatut;
}

export function OngletDepartements({
  peutConfigurer,
  inclureArchives,
}: {
  peutConfigurer: boolean;
  inclureArchives: boolean;
}): React.JSX.Element {
  const t = useTranslations('parametres');
  const tErreurs = useTranslations('erreurs');

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);
  // Toujours archivés compris : un nom archivé est pris, il faut le savoir
  // avant d'ajouter. Le filtre d'affichage s'applique ensuite.
  const departements = useDernier(
    useListe<DepartementFiche>(cheminListe('departements', true), version),
  );
  const equipes = useDernier(useListe<EquipeFiche>(cheminListe('equipes', true), version));
  const roles = useDernier(useListe<RoleRhFiche>(cheminListe('roles-rh', true), version));
  const actions = useActions(recharger, t, tErreurs);

  const [departementChoisi, setDepartementChoisi] = React.useState<string | null>(null);
  const [equipeChoisie, setEquipeChoisie] = React.useState<string | null>(null);
  const [renommage, setRenommage] = React.useState<{
    niveau: Niveau;
    id: string;
    nom: string;
  } | null>(null);
  const [effectif, setEffectif] = React.useState<Record<string, EffectifDepartement>>({});

  const erreur = departements.erreur ?? equipes.erreur ?? roles.erreur;
  if (erreur) {
    return (
      <ErrorBanner code={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur} onRetry={recharger} />
    );
  }
  if (departements.initial || equipes.initial || roles.initial) return <LoadingState />;

  const visible = (ligne: Ligne): boolean => inclureArchives || ligne.statut === 'ACTIVE';
  const listeDepartements = departements.items.filter(visible);
  const departement =
    listeDepartements.find((ligne) => ligne.id === departementChoisi) ?? listeDepartements[0];
  const toutesEquipes = equipes.items.filter((ligne) => ligne.departementId === departement?.id);
  const listeEquipes = toutesEquipes.filter(visible);
  const equipe = listeEquipes.find((ligne) => ligne.id === equipeChoisie) ?? listeEquipes[0];
  const tousRoles = roles.items.filter((ligne) => ligne.equipeId === equipe?.id);

  const creer = async (niveau: Niveau, nom: string): Promise<void> => {
    let cree: Ligne | null = null;
    const ok = await actions.agir(async () => {
      cree = await apiFetch<Ligne>(`/${niveau}`, {
        method: 'POST',
        body: {
          nom,
          ...(niveau === 'equipes' ? { departementId: departement?.id } : {}),
          ...(niveau === 'roles-rh' ? { equipeId: equipe?.id } : {}),
        },
      });
    }, t('succes.cree'));
    // La ligne ajoutée devient la ligne choisie : on enchaîne sur son niveau
    // suivant sans la rechercher.
    const nouvelle = cree as Ligne | null;
    if (!ok || !nouvelle) return;
    if (niveau === 'departements') setDepartementChoisi(nouvelle.id);
    if (niveau === 'equipes') setEquipeChoisie(nouvelle.id);
  };

  const changerStatut = (niveau: Niveau, id: string, statut: StructureStatut) =>
    actions.agir(
      () => apiFetch(`/${niveau}/${id}/statut`, { method: 'PATCH', body: { statut } }),
      statut === 'ARCHIVED' ? t('succes.archive') : t('succes.reactive'),
    );

  const supprimer = (niveau: Niveau, id: string) =>
    actions.agir(() => apiFetch(`/${niveau}/${id}`, { method: 'DELETE' }), t('succes.supprime'));

  async function renommer(): Promise<void> {
    if (!renommage) return;
    const ok = await actions.agir(
      () =>
        apiFetch(`/${renommage.niveau}/${renommage.id}`, {
          method: 'PATCH',
          body: { nom: renommage.nom },
        }),
      t('succes.modifie'),
    );
    if (ok) setRenommage(null);
  }

  /** Ce que porte le département, demandé au moment d'archiver. */
  function chargerEffectif(id: string): void {
    apiFetch<EffectifDepartement>(`/departements/${id}/effectif`)
      .then((resultat) => setEffectif((precedents) => ({ ...precedents, [id]: resultat })))
      .catch(() => {
        // Indisponible : la confirmation ordinaire reste affichée.
      });
  }

  function avertissement(ligne: Ligne): string | undefined {
    const porte = effectif[ligne.id];
    if (!porte || (porte.employes === 0 && porte.equipes === 0)) return undefined;
    return t('confirmation.archivagePeuple', {
      nom: ligne.nom,
      employes: porte.employes,
      equipes: porte.equipes,
    });
  }

  const colonne = (
    niveau: Niveau,
    icone: LucideIcon,
    toutes: readonly Ligne[],
    options: {
      choisie?: string | undefined;
      onChoisir?: (id: string) => void;
      proposes: readonly string[];
      ferme?: string | undefined;
      sous?: string | undefined;
      compte?: (id: string) => number;
    },
  ): React.JSX.Element => (
    <Colonne
      niveau={niveau}
      icone={icone}
      lignes={toutes.filter(visible)}
      toutes={toutes}
      peutConfigurer={peutConfigurer}
      enCours={actions.enCours}
      onCreer={(nom) => creer(niveau, nom)}
      actionsDe={(ligne) => (
        <BoutonsDeLigne
          statut={ligne.statut}
          enCours={actions.enCours}
          nom={ligne.nom}
          onModifier={() => setRenommage({ niveau, id: ligne.id, nom: ligne.nom })}
          onArchiver={() => void changerStatut(niveau, ligne.id, 'ARCHIVED')}
          onReactiver={() => void changerStatut(niveau, ligne.id, 'ACTIVE')}
          onSupprimer={() => void supprimer(niveau, ligne.id)}
          {...(niveau === 'departements'
            ? {
                onAvantArchivage: () => chargerEffectif(ligne.id),
                avertissementArchivage: avertissement(ligne),
              }
            : {})}
        />
      )}
      {...options}
    />
  );

  return (
    <div className="space-y-4">
      <BandeauActions erreur={renommage ? null : actions.erreur} succes={actions.succes} />

      <div className="grid items-start gap-4 lg:grid-cols-3">
        {colonne('departements', Building2, departements.items, {
          choisie: departement?.id,
          onChoisir: (id) => {
            setDepartementChoisi(id);
            setEquipeChoisie(null);
          },
          proposes: DEPARTEMENTS_PROPOSES,
          compte: (id) => equipes.items.filter((l) => l.departementId === id && visible(l)).length,
        })}
        {colonne('equipes', UsersRound, toutesEquipes, {
          choisie: equipe?.id,
          onChoisir: setEquipeChoisie,
          proposes: departement ? equipesProposees(departement.nom) : [],
          sous: departement?.nom,
          ferme: departement ? undefined : t('structure.choisirDepartement'),
          compte: (id) => roles.items.filter((l) => l.equipeId === id && visible(l)).length,
        })}
        {colonne('roles-rh', IdCard, tousRoles, {
          proposes: departement && equipe ? rolesProposes(departement.nom, equipe.nom) : [],
          sous: equipe?.nom,
          ferme: equipe ? undefined : t('structure.choisirEquipe'),
        })}
      </div>

      <Dialog open={renommage !== null} onOpenChange={(ouvert) => !ouvert && setRenommage(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>{t('structure.renommer')}</DialogTitle>
            <DialogDescription>{t('structure.aideRenommer')}</DialogDescription>
          </DialogHeader>
          <BandeauActions erreur={actions.erreur} succes={null} />
          <FormField id="structure-nom" label={t('champs.nom')} required>
            <Input
              value={renommage?.nom ?? ''}
              onChange={(evenement) =>
                setRenommage((p) => (p ? { ...p, nom: evenement.target.value } : p))
              }
            />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setRenommage(null)}>
              {t('dialogue.annuler')}
            </Button>
            <Button type="button" disabled={actions.enCours} onClick={() => void renommer()}>
              {t('dialogue.enregistrer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Une colonne : ses lignes, et de quoi en ajouter une. */
function Colonne({
  niveau,
  icone: Icone,
  lignes,
  toutes,
  choisie,
  onChoisir,
  proposes,
  sous,
  ferme,
  compte,
  peutConfigurer,
  enCours,
  onCreer,
  actionsDe,
}: {
  niveau: Niveau;
  icone: LucideIcon;
  lignes: readonly Ligne[];
  toutes: readonly Ligne[];
  choisie?: string | undefined;
  onChoisir?: (id: string) => void;
  proposes: readonly string[];
  sous?: string | undefined;
  ferme?: string | undefined;
  compte?: (id: string) => number;
  peutConfigurer: boolean;
  enCours: boolean;
  onCreer: (nom: string) => Promise<void>;
  actionsDe: (ligne: Ligne) => React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('parametres.structure');
  const [aAjouter, setAAjouter] = React.useState('');
  const pris = new Set(toutes.map((ligne) => cleLibelle(ligne.nom)));
  const titreId = `colonne-${niveau}`;

  const ajouter = (nom: string): void => {
    setAAjouter('');
    void onCreer(nom);
  };

  return (
    <section
      aria-labelledby={titreId}
      className="border-border-soft bg-card shadow-card flex flex-col rounded-xl border"
    >
      <header className="border-border-soft flex items-center gap-3 border-b p-4">
        <span className="bg-primary-surface text-primary-on-surface rounded-lg p-2">
          <Icone aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0">
          <h3 id={titreId} className="font-semibold">
            {t(`${niveau}.titre`)}
          </h3>
          <p className="text-muted-foreground truncate text-xs">
            {sous ? t('dans', { nom: sous }) : t(`${niveau}.aide`)}
          </p>
        </div>
      </header>

      {ferme ? (
        <p className="text-muted-foreground p-4 text-sm">{ferme}</p>
      ) : (
        <>
          <ul className="flex-1 space-y-1 p-2">
            {lignes.length === 0 ? (
              <li className="text-muted-foreground px-2 py-3 text-sm">{t(`${niveau}.aucun`)}</li>
            ) : null}
            {lignes.map((ligne) => (
              <li
                key={ligne.id}
                className={cn(
                  'flex items-center gap-1 rounded-lg pr-1',
                  ligne.id === choisie ? 'bg-primary-surface' : 'hover:bg-muted',
                )}
              >
                {onChoisir ? (
                  <button
                    type="button"
                    aria-pressed={ligne.id === choisie}
                    onClick={() => onChoisir(ligne.id)}
                    className="min-w-0 flex-1 px-3 py-2 text-left"
                  >
                    <Contenu ligne={ligne} nombre={compte?.(ligne.id)} niveau={niveau} />
                  </button>
                ) : (
                  <div className="min-w-0 flex-1 px-3 py-2">
                    <Contenu ligne={ligne} niveau={niveau} />
                  </div>
                )}
                {peutConfigurer ? actionsDe(ligne) : null}
              </li>
            ))}
          </ul>

          {peutConfigurer ? (
            <div className="border-border-soft flex flex-wrap items-start gap-2 border-t p-3">
              <div className="min-w-40 flex-1">
                <SelecteurAjout
                  id={`ajout-${niveau}`}
                  aria-label={t(`${niveau}.ajouter`)}
                  value={aAjouter}
                  options={proposes
                    .filter((nom) => !pris.has(cleLibelle(nom)))
                    .map((nom) => ({ value: nom, label: nom }))}
                  dejaPris={toutes.map((ligne) => ligne.nom)}
                  placeholder={t(`${niveau}.ajouter`)}
                  libelleAjouter={t(`${niveau}.autre`)}
                  disabled={enCours}
                  onChange={setAAjouter}
                  onAjouter={ajouter}
                />
              </div>
              {aAjouter ? (
                <Button type="button" disabled={enCours} onClick={() => ajouter(aAjouter)}>
                  {t('ajouter')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function Contenu({
  ligne,
  nombre,
  niveau,
}: {
  ligne: Ligne;
  nombre?: number | undefined;
  niveau: Niveau;
}): React.JSX.Element {
  const t = useTranslations('parametres');
  return (
    <>
      <span className="block truncate text-sm font-medium">{ligne.nom}</span>
      <span className="text-muted-foreground block truncate text-xs">
        <span className="font-mono">{ligne.code}</span>
        {nombre === undefined ? null : ` · ${t(`structure.${niveau}.compte`, { nombre })}`}
        {ligne.statut === 'ARCHIVED' ? ` · ${t('statuts.archived')}` : null}
      </span>
    </>
  );
}

/**
 * Garde la dernière liste reçue pendant un rechargement : sans cela les trois
 * colonnes disparaissent à chaque ajout, et la ligne choisie avec elles.
 */
function useDernier<T>(etat: ReturnType<typeof useListe<T>>): {
  items: readonly T[];
  initial: boolean;
  erreur: ReturnType<typeof useListe<T>>['erreur'];
} {
  const [dernier, setDernier] = React.useState<readonly T[] | null>(null);
  if (!etat.chargement && !etat.erreur && dernier !== etat.items) setDernier(etat.items);
  return {
    items: etat.chargement ? (dernier ?? []) : etat.items,
    initial: etat.chargement && dernier === null,
    erreur: etat.erreur,
  };
}
