'use client';

import type { SiteFiche } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { FormField } from '@/components/common/form-field';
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
import { cheminListe, useActions, useListe } from './commun';
import { BandeauActions, BoutonsDeLigne } from './elements';

/**
 * Onglet « Sites » de l'écran `CFG-SET-001` (HRP-034).
 *
 * Le **fuseau est obligatoire** et proposé par le moteur (`Intl`) plutôt que
 * par une liste recopiée : c'est lui qui décidera du jour ouvré des employés
 * du site, et une liste figée se périme (`HRP-033`, CA-4).
 */

interface Saisie {
  code: string;
  nom: string;
  pays: string;
  ville: string;
  fuseau: string;
  calendrierJoursFeries: string;
}

const VIDE: Saisie = {
  code: '',
  nom: '',
  pays: '',
  ville: '',
  fuseau: '',
  calendrierJoursFeries: '',
};

/** Fuseaux connus du moteur. Vide sur un navigateur qui ne les expose pas. */
function fuseauxConnus(): readonly string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (cle: string) => string[] };
  try {
    return intl.supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
}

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

  const fuseaux = React.useMemo(() => fuseauxConnus(), []);

  async function enregistrer(): Promise<void> {
    if (!edition) return;
    const { site, saisie } = edition;

    const corps = {
      nom: saisie.nom,
      pays: saisie.pays,
      ville: saisie.ville,
      fuseau: saisie.fuseau,
      // `null` et non l'omission quand le champ est vide : omettre laisserait
      // le site attaché au calendrier qu'on vient d'effacer à l'écran.
      calendrierJoursFeries: saisie.calendrierJoursFeries.trim() || null,
      ...(site ? {} : { code: saisie.code }),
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
    { key: 'pays', header: t('colonnes.pays'), cell: (ligne) => ligne.pays },
    { key: 'fuseau', header: t('colonnes.fuseau'), cell: (ligne) => ligne.fuseau },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      cell: (ligne) => t(`statuts.${ligne.statut.toLowerCase()}`),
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
                        code: ligne.code,
                        nom: ligne.nom,
                        pays: ligne.pays,
                        ville: ligne.ville,
                        fuseau: ligne.fuseau,
                        calendrierJoursFeries: ligne.calendrierJoursFeries ?? '',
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

          <div className="space-y-3">
            {edition?.site ? null : (
              <FormField
                id="site-code"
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

            <FormField id="site-nom" label={t('champs.nom')} required>
              <Input
                value={edition?.saisie.nom ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, nom: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>

            <FormField id="site-ville" label={t('champs.ville')} required>
              <Input
                value={edition?.saisie.ville ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, ville: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>

            <FormField id="site-pays" label={t('champs.pays')} hint={t('champs.aidePays')} required>
              <Input
                maxLength={2}
                value={edition?.saisie.pays ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, pays: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>

            <FormField
              id="site-fuseau"
              label={t('champs.fuseau')}
              hint={t('champs.aideFuseau')}
              required
            >
              <Input
                list="fuseaux-connus"
                value={edition?.saisie.fuseau ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, fuseau: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>
            <datalist id="fuseaux-connus">
              {fuseaux.map((fuseau) => (
                <option key={fuseau} value={fuseau} />
              ))}
            </datalist>

            <FormField
              id="site-calendrier"
              label={t('champs.calendrier')}
              hint={t('champs.aideCalendrier')}
            >
              <Input
                value={edition?.saisie.calendrierJoursFeries ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p
                      ? {
                          ...p,
                          saisie: { ...p.saisie, calendrierJoursFeries: evenement.target.value },
                        }
                      : p,
                  )
                }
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
