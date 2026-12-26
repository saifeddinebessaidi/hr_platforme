'use client';

import { fuseauxDuPays, nomDuPays, type SiteFiche } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ChampCode } from '@/components/common/champ-code';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { FormField } from '@/components/common/form-field';
import { ChampFuseau, SelecteurPays, SelecteurVille } from '@/components/common/lieu';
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
import { apiFetch } from '@/lib/api';
import { BadgeStatut } from '@/components/ui/badge';
import { cheminListe, useActions, useListe } from './commun';
import { BandeauActions, BoutonsDeLigne } from './elements';

/**
 * Onglet « Sites » de l'écran `CFG-SET-001` (HRP-034).
 *
 * Pays et ville se choisissent, le **fuseau se déduit du pays** : c'est lui
 * qui décide du jour ouvré des employés du site. Le calendrier de jours
 * fériés n'est pas demandé ici — celui du pays est rattaché par le serveur,
 * et il se tient dans les paramètres de congés.
 */

interface Saisie {
  nom: string;
  pays: string;
  ville: string;
  fuseau: string;
}

const VIDE: Saisie = {
  nom: '',
  pays: '',
  ville: '',
  fuseau: '',
};

export function OngletSites({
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
  const { chargement, items, erreur } = useListe<SiteFiche>(
    cheminListe('sites', inclureArchives),
    version,
  );
  const actions = useActions(recharger, t, tErreurs);

  /** Site en cours d'édition. `null` : aucune boîte ouverte. */
  const [edition, setEdition] = React.useState<{ site: SiteFiche | null; saisie: Saisie } | null>(
    null,
  );

  const poser = (champs: Partial<Saisie>): void =>
    setEdition((p) => (p ? { ...p, saisie: { ...p.saisie, ...champs } } : p));

  const villesConnues = items.filter((s) => s.pays === edition?.saisie.pays).map((s) => s.ville);

  async function enregistrer(): Promise<void> {
    if (!edition) return;
    const { site, saisie } = edition;

    const corps = {
      nom: saisie.nom,
      pays: saisie.pays,
      ville: saisie.ville,
      fuseau: saisie.fuseau,
    };

    const ok = await actions.agir(
      () =>
        apiFetch(site ? `/sites/${site.id}` : '/sites', {
          method: site ? 'PATCH' : 'POST',
          body: corps,
        }),
      site ? t('succes.modifie') : t('succes.cree'),
    );

    if (ok) setEdition(null);
  }

  const changerStatut = (site: SiteFiche, statut: 'ACTIVE' | 'ARCHIVED') =>
    actions.agir(
      () => apiFetch(`/sites/${site.id}/statut`, { method: 'PATCH', body: { statut } }),
      statut === 'ARCHIVED' ? t('succes.archive') : t('succes.reactive'),
    );

  const supprimer = (site: SiteFiche) =>
    actions.agir(() => apiFetch(`/sites/${site.id}`, { method: 'DELETE' }), t('succes.supprime'));

  const colonnes: readonly DataTableColumn<SiteFiche>[] = [
    { key: 'code', header: t('colonnes.code'), cell: (ligne) => ligne.code },
    { key: 'nom', header: t('colonnes.nom'), cell: (ligne) => ligne.nom },
    { key: 'ville', header: t('colonnes.ville'), cell: (ligne) => ligne.ville },
    { key: 'pays', header: t('colonnes.pays'), cell: (ligne) => nomDuPays(ligne.pays) },
    { key: 'fuseau', header: t('colonnes.fuseau'), cell: (ligne) => ligne.fuseau },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      cell: (ligne) => (
        <BadgeStatut statut={ligne.statut}>
          {t(`statuts.${ligne.statut.toLowerCase()}`)}
        </BadgeStatut>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {peutConfigurer ? (
        <div className="flex justify-end">
          <Button type="button" onClick={() => setEdition({ site: null, saisie: VIDE })}>
            {t('sites.ajouter')}
          </Button>
        </div>
      ) : null}

      {/*
        Le bandeau se tait pendant qu'une boîte de dialogue est ouverte : la
        boîte est modale, et un message rendu derrière elle est invisible —
        et retiré de l'arbre d'accessibilité par-dessus le marché.
      */}
      <BandeauActions erreur={edition ? null : actions.erreur} succes={actions.succes} />

      <DataTable
        columns={colonnes}
        rows={items}
        rowKey={(ligne) => ligne.id}
        caption={t('sites.legende')}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={recharger}
        emptyDescription={t('sites.aucun')}
        {...(peutConfigurer
          ? {
              rowActions: (ligne: SiteFiche) => (
                <BoutonsDeLigne
                  statut={ligne.statut}
                  enCours={actions.enCours}
                  nom={ligne.nom}
                  onModifier={() =>
                    setEdition({
                      site: ligne,
                      saisie: {
                        nom: ligne.nom,
                        pays: ligne.pays,
                        ville: ligne.ville,
                        fuseau: ligne.fuseau,
                      },
                    })
                  }
                  onArchiver={() => void changerStatut(ligne, 'ARCHIVED')}
                  onReactiver={() => void changerStatut(ligne, 'ACTIVE')}
                  onSupprimer={() => void supprimer(ligne)}
                />
              ),
            }
          : {})}
      />

      <Dialog open={edition !== null} onOpenChange={(ouvert) => !ouvert && setEdition(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>
              {edition?.site ? t('sites.titreEdition') : t('sites.titreCreation')}
            </DialogTitle>
            <DialogDescription>{t('sites.description')}</DialogDescription>
          </DialogHeader>

          <BandeauActions erreur={actions.erreur} succes={null} />

          <div className="grid gap-3 sm:grid-cols-2">
            <ChampCode
              key={edition?.site?.id ?? 'nouveau'}
              id="site-code"
              chemin="/sites/prochain-code"
              valeur={edition?.site?.code}
            />

            <FormField id="site-nom" label={t('champs.nom')} required>
              <Input
                value={edition?.saisie.nom ?? ''}
                onChange={(evenement) => poser({ nom: evenement.target.value })}
              />
            </FormField>

            <FormField id="site-pays" label={t('champs.pays')} required>
              <SelecteurPays
                value={edition?.saisie.pays ?? ''}
                // La ville d'un autre pays ne vaut plus rien ; le fuseau suit.
                onChange={(pays) =>
                  poser({ pays, ville: '', fuseau: fuseauxDuPays(pays)[0] ?? '' })
                }
              />
            </FormField>

            <FormField id="site-ville" label={t('champs.ville')} required>
              <SelecteurVille
                pays={edition?.saisie.pays ?? ''}
                value={edition?.saisie.ville ?? ''}
                connues={villesConnues}
                onChange={(ville) => poser({ ville })}
              />
            </FormField>

            <FormField
              id="site-fuseau"
              className="sm:col-span-2"
              label={t('champs.fuseau')}
              hint={t('champs.aideFuseau')}
              required
            >
              <ChampFuseau
                pays={edition?.saisie.pays ?? ''}
                value={edition?.saisie.fuseau ?? ''}
                onChange={(fuseau) => poser({ fuseau })}
              />
            </FormField>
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
