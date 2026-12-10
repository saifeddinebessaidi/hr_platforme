'use client';

import type { DepartementFiche, EffectifDepartement } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Arbre } from '@/components/common/arbre';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorBanner } from '@/components/common/error-banner';
import { FormField } from '@/components/common/form-field';
import { LoadingState } from '@/components/common/loading-state';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api';
import { cheminListe, useActions, useListe } from './commun';
import { BandeauActions, BoutonsDeLigne } from './elements';

/**
 * Onglet « Départements » de l'écran `CFG-SET-001` (HRP-034).
 *
 * L'arbre est monté **côté navigateur** à partir d'une liste plate : c'est ce
 * qui permet d'insérer un enfant sous son parent sans recharger l'écran
 * (`CA-1`). Le parent est déplié d'office après la création — sinon la ligne
 * qu'on vient d'ajouter n'apparaît nulle part, et on la recrée.
 *
 * L'archivage annonce **ce que le département porte** avant de demander
 * confirmation (`CA-3`) : le chiffre est demandé au serveur au moment où l'on
 * ouvre la confirmation, pas chargé pour chaque ligne de l'arbre.
 */

interface Saisie {
  code: string;
  nom: string;
  parentId: string;
}

const VIDE: Saisie = { code: '', nom: '', parentId: '' };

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
  const { chargement, items, erreur } = useListe<DepartementFiche>(
    cheminListe('departements', inclureArchives),
    version,
  );
  const actions = useActions(recharger, t, tErreurs);

  const [deplies, setDeplies] = React.useState<ReadonlySet<string>>(new Set());
  const [edition, setEdition] = React.useState<{
    departement: DepartementFiche | null;
    saisie: Saisie;
  } | null>(null);

  /** Effectif du département dont on ouvre la confirmation d'archivage. */
  const [effectif, setEffectif] = React.useState<Record<string, EffectifDepartement>>({});

  // Tout est déplié à l'arrivée : une hiérarchie qu'on découvre repliée oblige
  // à cliquer avant de savoir ce qu'elle contient.
  const premierChargement = React.useRef(true);
  React.useEffect(() => {
    if (chargement || !premierChargement.current || items.length === 0) return;
    premierChargement.current = false;
    setDeplies(new Set(items.map((item) => item.id)));
  }, [chargement, items]);

  const basculer = (id: string): void =>
    setDeplies((precedents) => {
      const suivants = new Set(precedents);
      if (suivants.has(id)) suivants.delete(id);
      else suivants.add(id);
      return suivants;
    });

  async function enregistrer(): Promise<void> {
    if (!edition) return;
    const { departement, saisie } = edition;
    const parentId = saisie.parentId === '' ? null : saisie.parentId;

    const corps = {
      nom: saisie.nom,
      parentId,
      ...(departement ? {} : { code: saisie.code }),
    };

    const ok = await actions.agir(
      () =>
        apiFetch(departement ? `/departements/${departement.id}` : '/departements', {
          method: departement ? 'PATCH' : 'POST',
          body: corps,
        }),
      departement ? t('succes.modifie') : t('succes.cree'),
    );

    if (!ok) return;

    // Le parent est déplié : sans cela l'enfant qu'on vient de créer n'est
    // visible nulle part, et on le recrée (`CA-1`).
    if (parentId !== null) setDeplies((precedents) => new Set(precedents).add(parentId));
    setEdition(null);
  }

  const changerStatut = (departement: DepartementFiche, statut: 'ACTIVE' | 'ARCHIVED') =>
    actions.agir(
      () =>
        apiFetch(`/departements/${departement.id}/statut`, { method: 'PATCH', body: { statut } }),
      statut === 'ARCHIVED' ? t('succes.archive') : t('succes.reactive'),
    );

  const supprimer = (departement: DepartementFiche) =>
    actions.agir(
      () => apiFetch(`/departements/${departement.id}`, { method: 'DELETE' }),
      t('succes.supprime'),
    );

  /** Demande au serveur ce que le département porte, pour l'avertissement. */
  function chargerEffectif(id: string): void {
    apiFetch<EffectifDepartement>(`/departements/${id}/effectif`)
      .then((resultat) => setEffectif((precedents) => ({ ...precedents, [id]: resultat })))
      .catch(() => {
        // Un avertissement indisponible ne doit pas empêcher d'archiver : la
        // confirmation ordinaire reste affichée.
      });
  }

  function avertissement(departement: DepartementFiche): string | undefined {
    const porte = effectif[departement.id];
    if (!porte) return undefined;
    if (porte.employes === 0 && porte.sousDepartements === 0) return undefined;

    return t('confirmation.archivagePeuple', {
      nom: departement.nom,
      employes: porte.employes,
      sousDepartements: porte.sousDepartements,
    });
  }

  if (chargement) return <LoadingState />;
  if (erreur) {
    return (
      <ErrorBanner code={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur} onRetry={recharger} />
    );
  }

  return (
    <div className="space-y-4">
      {peutConfigurer ? (
        <div className="flex justify-end">
          <Button type="button" onClick={() => setEdition({ departement: null, saisie: VIDE })}>
            {t('departements.ajouter')}
          </Button>
        </div>
      ) : null}

      {/*
        Le bandeau se tait pendant qu'une boîte de dialogue est ouverte : la
        boîte est modale, et un message rendu derrière elle est invisible —
        et retiré de l'arbre d'accessibilité par-dessus le marché.
      */}
      <BandeauActions erreur={edition ? null : actions.erreur} succes={actions.succes} />

      {items.length === 0 ? (
        <EmptyState description={t('departements.aucun')} />
      ) : (
        <Arbre
          noeuds={items}
          label={t('departements.legende')}
          deplies={deplies}
          onBasculer={basculer}
          libelleDeplier={t('arbre.deplier')}
          libelleReplier={t('arbre.replier')}
          rendu={(departement) => (
            <>
              <span className="text-muted-foreground font-mono text-xs">{departement.code}</span>
              <span className="font-medium">{departement.nom}</span>
              {departement.statut === 'ARCHIVED' ? (
                <span className="text-muted-foreground text-xs">{t('statuts.archived')}</span>
              ) : null}

              {peutConfigurer ? (
                <div className="ml-auto">
                  <BoutonsDeLigne
                    statut={departement.statut}
                    enCours={actions.enCours}
                    nom={departement.nom}
                    onModifier={() =>
                      setEdition({
                        departement,
                        saisie: {
                          code: departement.code,
                          nom: departement.nom,
                          parentId: departement.parentId ?? '',
                        },
                      })
                    }
                    onAvantArchivage={() => chargerEffectif(departement.id)}
                    avertissementArchivage={avertissement(departement)}
                    onArchiver={() => void changerStatut(departement, 'ARCHIVED')}
                    onReactiver={() => void changerStatut(departement, 'ACTIVE')}
                    onSupprimer={() => void supprimer(departement)}
                  />
                </div>
              ) : null}
            </>
          )}
        />
      )}

      <Dialog open={edition !== null} onOpenChange={(ouvert) => !ouvert && setEdition(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>
              {edition?.departement
                ? t('departements.titreEdition')
                : t('departements.titreCreation')}
            </DialogTitle>
            <DialogDescription>{t('departements.description')}</DialogDescription>
          </DialogHeader>

          <BandeauActions erreur={actions.erreur} succes={null} />

          <div className="space-y-3">
            {edition?.departement ? null : (
              <FormField
                id="departement-code"
                label={t('champs.code')}
                hint={t('champs.aideCode')}
                required
              >
                <Input
                  value={edition?.saisie.code ?? ''}
                  onChange={(evenement) =>
                    setEdition((p) =>
                      p ? { ...p, saisie: { ...p.saisie, code: evenement.target.value } } : p,
                    )
                  }
                />
              </FormField>
            )}

            <FormField id="departement-nom" label={t('champs.nom')} required>
              <Input
                value={edition?.saisie.nom ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, nom: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>

            <div className="space-y-1.5">
              <Label htmlFor="departement-parent">{t('champs.parent')}</Label>
              <select
                id="departement-parent"
                value={edition?.saisie.parentId ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, parentId: evenement.target.value } } : p,
                  )
                }
                className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              >
                <option value="">{t('departements.aucunParent')}</option>
                {items
                  // Se prendre soi-même pour parent est refusé par le serveur
                  // (`CA-1`) ; l'écran n'a pas besoin de le proposer. Les
                  // descendants, eux, restent proposés : les écarter ici
                  // demanderait de rejouer la détection de boucle côté
                  // navigateur, et c'est le genre de règle qu'on ne veut
                  // écrire qu'une fois.
                  .filter((candidat) => candidat.id !== edition?.departement?.id)
                  .map((candidat) => (
                    <option key={candidat.id} value={candidat.id}>
                      {candidat.nom}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEdition(null)}>
              {t('dialogue.annuler')}
            </Button>
            <Button type="button" disabled={actions.enCours} onClick={() => void enregistrer()}>
              {t('dialogue.enregistrer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
