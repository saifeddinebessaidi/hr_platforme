'use client';

import {
  aUnCalendrierNational,
  type CalendrierFeriesFiche,
  type ImportCalendrierResultat,
  type JourFerieFiche,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { FormField } from '@/components/common/form-field';
import { BandeauActions, BoutonsDeLigne } from '@/components/organisation/elements';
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

/**
 * Onglet « Jours fériés » de l'écran `CFG-LEA-001` (HRP-057).
 *
 * L'import d'un calendrier national **amorce** la saisie (`CA-3`) : les jours
 * créés sont des lignes ordinaires, modifiables et supprimables une à une.
 * Le catalogue ne calcule pas les fêtes lunaires — il le **dit** plutôt que
 * de proposer une liste qui aurait l'air complète, parce que personne ne
 * relit une liste qui a l'air complète.
 */

interface SaisieCalendrier {
  code: string;
  nom: string;
  pays: string;
}

const VIDE: SaisieCalendrier = { code: '', nom: '', pays: '' };

export function OngletJoursFeries({
  peutConfigurer,
  inclureArchives,
}: {
  peutConfigurer: boolean;
  inclureArchives: boolean;
}): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const tErreurs = useTranslations('erreurs');

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);
  const { chargement, items, erreur } = useListe<CalendrierFeriesFiche>(
    cheminListe('calendriers-feries', inclureArchives),
    version,
  );
  const actions = useActions(recharger, t, tErreurs);

  const [edition, setEdition] = React.useState<{
    calendrier: CalendrierFeriesFiche | null;
    saisie: SaisieCalendrier;
  } | null>(null);
  /**
   * Le calendrier ouvert est **gardé en état**, et non retrouvé dans la liste
   * à chaque rendu : la liste se recharge après une écriture, et pendant ce
   * rechargement elle est vide — le dialogue se démonterait, emportant la
   * saisie en cours et le résultat de l'import qu'on venait d'afficher.
   */
  const [ouvert, setOuvert] = React.useState<CalendrierFeriesFiche | null>(null);

  async function enregistrer(): Promise<void> {
    if (!edition) return;
    const { calendrier, saisie } = edition;

    const ok = await actions.agir(
      () =>
        apiFetch(calendrier ? `/calendriers-feries/${calendrier.id}` : '/calendriers-feries', {
          method: calendrier ? 'PATCH' : 'POST',
          body: {
            nom: saisie.nom,
            pays: saisie.pays,
            ...(calendrier ? {} : { code: saisie.code }),
          },
        }),
      calendrier ? t('succes.modifie') : t('succes.cree'),
    );

    if (ok) setEdition(null);
  }

  const changerStatut = (calendrier: CalendrierFeriesFiche, statut: 'ACTIVE' | 'ARCHIVED') =>
    actions.agir(
      () =>
        apiFetch(`/calendriers-feries/${calendrier.id}/statut`, {
          method: 'PATCH',
          body: { statut },
        }),
      statut === 'ARCHIVED' ? t('succes.archive') : t('succes.reactive'),
    );

  const supprimer = (calendrier: CalendrierFeriesFiche) =>
    actions.agir(
      () => apiFetch(`/calendriers-feries/${calendrier.id}`, { method: 'DELETE' }),
      t('succes.supprime'),
    );

  const colonnes: readonly DataTableColumn<CalendrierFeriesFiche>[] = [
    { key: 'code', header: t('colonnes.code'), cell: (ligne) => ligne.code },
    { key: 'nom', header: t('colonnes.nom'), cell: (ligne) => ligne.nom },
    { key: 'pays', header: t('colonnes.pays'), cell: (ligne) => ligne.pays },
    {
      key: 'jours',
      header: t('colonnes.jours'),
      align: 'right',
      cell: (ligne) => ligne.jours.length,
    },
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
          <Button type="button" onClick={() => setEdition({ calendrier: null, saisie: VIDE })}>
            {t('calendriers.ajouter')}
          </Button>
        </div>
      ) : null}

      <BandeauActions
        erreur={edition !== null || ouvert !== null ? null : actions.erreur}
        succes={actions.succes}
      />

      <DataTable
        columns={colonnes}
        rows={items}
        rowKey={(ligne) => ligne.id}
        caption={t('calendriers.legende')}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={recharger}
        emptyDescription={t('calendriers.aucun')}
        rowActions={(ligne: CalendrierFeriesFiche) => (
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOuvert(ligne)}>
              {t('calendriers.voirLesJours')}
            </Button>
            {peutConfigurer ? (
              <BoutonsDeLigne
                statut={ligne.statut}
                enCours={actions.enCours}
                nom={ligne.nom}
                onModifier={() =>
                  setEdition({
                    calendrier: ligne,
                    saisie: { code: ligne.code, nom: ligne.nom, pays: ligne.pays },
                  })
                }
                onArchiver={() => void changerStatut(ligne, 'ARCHIVED')}
                onReactiver={() => void changerStatut(ligne, 'ACTIVE')}
                onSupprimer={() => void supprimer(ligne)}
              />
            ) : null}
          </div>
        )}
      />

      <Dialog open={edition !== null} onOpenChange={(etat) => !etat && setEdition(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>
              {edition?.calendrier ? t('calendriers.titreEdition') : t('calendriers.titreCreation')}
            </DialogTitle>
            <DialogDescription>{t('calendriers.description')}</DialogDescription>
          </DialogHeader>

          <BandeauActions erreur={actions.erreur} succes={null} />

          <div className="space-y-3">
            {edition?.calendrier ? null : (
              <FormField
                id="calendrier-code"
                label={t('champs.code')}
                hint={t('champs.aideCodeCalendrier')}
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

            <FormField id="calendrier-nom" label={t('champs.nom')} required>
              <Input
                value={edition?.saisie.nom ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, nom: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>

            <FormField
              id="calendrier-pays"
              label={t('champs.pays')}
              hint={t('champs.aidePays')}
              required
            >
              <Input
                value={edition?.saisie.pays ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, pays: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEdition(null)}>
              {t('actions.annuler')}
            </Button>
            <Button type="button" disabled={actions.enCours} onClick={() => void enregistrer()}>
              {t('actions.enregistrer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {ouvert ? (
        <JoursDuCalendrier
          key={ouvert.id}
          calendrier={ouvert}
          peutConfigurer={peutConfigurer}
          onFerme={() => {
            setOuvert(null);
            // Le compteur de jours de la liste a pu changer : on le rejoue au
            // serveur plutôt que de le recomposer de tête.
            recharger();
          }}
        />
      ) : null}
    </div>
  );
}

/** Les jours d'un calendrier : import national, puis retouche ligne à ligne. */
function JoursDuCalendrier({
  calendrier,
  peutConfigurer,
  onFerme,
}: {
  calendrier: CalendrierFeriesFiche;
  peutConfigurer: boolean;
  onFerme: () => void;
}): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const tFeries = useTranslations('conges.feries');
  const tErreurs = useTranslations('erreurs');

  // Le dialogue tient sa propre liste : elle naît du calendrier passé en
  // propriété et se remonte par la clé, jamais par un effet de
  // synchronisation — un effet écraserait la saisie en cours.
  const [jours, setJours] = React.useState<JourFerieFiche[]>([...calendrier.jours]);
  const [annee, setAnnee] = React.useState(String(new Date().getFullYear()));
  const [nonGeneres, setNonGeneres] = React.useState<readonly string[]>([]);

  const actions = useActions(() => undefined, t, tErreurs);

  const importer = (remplacer: boolean) =>
    actions.agir(async () => {
      const resultat = await apiFetch<ImportCalendrierResultat>(
        `/calendriers-feries/${calendrier.id}/importer`,
        { method: 'POST', body: { annee: Number(annee), remplacer } },
      );
      setJours([...resultat.calendrier.jours]);
      setNonGeneres(resultat.joursNonGeneres);
    }, t('succes.importe'));

  const enregistrer = () =>
    actions.agir(
      () =>
        apiFetch(`/calendriers-feries/${calendrier.id}/jours`, {
          method: 'PUT',
          body: {
            jours: jours.map((jour) => ({
              date: jour.date,
              libelle: jour.libelle,
              chome: jour.chome,
            })),
          },
        }),
      t('succes.joursEnregistres'),
    );

  return (
    <Dialog open onOpenChange={(etat) => !etat && onFerme()}>
      <DialogContent closeLabel={t('dialogue.fermer')}>
        <DialogHeader>
          <DialogTitle>{t('jours.titre', { nom: calendrier.nom })}</DialogTitle>
          <DialogDescription>{t('jours.description')}</DialogDescription>
        </DialogHeader>

        <BandeauActions erreur={actions.erreur} succes={actions.succes} />

        {peutConfigurer ? (
          <div className="flex flex-wrap items-end gap-2">
            <FormField id="import-annee" label={t('champs.annee')}>
              <Input
                type="number"
                min={2000}
                max={2100}
                value={annee}
                onChange={(evenement) => setAnnee(evenement.target.value)}
              />
            </FormField>
            <Button
              type="button"
              disabled={actions.enCours || !aUnCalendrierNational(calendrier.pays)}
              onClick={() => void importer(false)}
            >
              {t('jours.importer')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={actions.enCours || !aUnCalendrierNational(calendrier.pays)}
              onClick={() => void importer(true)}
            >
              {t('jours.remplacer')}
            </Button>
          </div>
        ) : null}

        {aUnCalendrierNational(calendrier.pays) ? null : (
          <p role="note" className="text-muted-foreground text-sm">
            {t('jours.sansCatalogue', { pays: calendrier.pays })}
          </p>
        )}

        {nonGeneres.length > 0 ? (
          <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
            {t('jours.nonGeneres', {
              fetes: nonGeneres.map((cle) => tFeries(cle.replace('conges.feries.', ''))).join(', '),
            })}
          </p>
        ) : null}

        <div className="max-h-80 space-y-2 overflow-y-auto">
          {jours.length === 0 ? <p className="text-sm">{t('jours.aucun')}</p> : null}
          {jours.map((jour, rang) => (
            <div key={jour.id} className="flex flex-wrap items-center gap-2">
              <Input
                type="date"
                className="w-40"
                aria-label={t('champs.date')}
                disabled={!peutConfigurer}
                value={jour.date}
                onChange={(evenement) =>
                  setJours((liste) =>
                    liste.map((ligne, index) =>
                      index === rang ? { ...ligne, date: evenement.target.value } : ligne,
                    ),
                  )
                }
              />
              <Input
                className="flex-1"
                aria-label={t('champs.libelle')}
                disabled={!peutConfigurer}
                value={jour.libelle}
                onChange={(evenement) =>
                  setJours((liste) =>
                    liste.map((ligne, index) =>
                      index === rang ? { ...ligne, libelle: evenement.target.value } : ligne,
                    ),
                  )
                }
              />
              <label className="flex items-center gap-1 text-sm">
                <input
                  type="checkbox"
                  disabled={!peutConfigurer}
                  checked={jour.chome}
                  onChange={(evenement) =>
                    setJours((liste) =>
                      liste.map((ligne, index) =>
                        index === rang ? { ...ligne, chome: evenement.target.checked } : ligne,
                      ),
                    )
                  }
                />
                {t('champs.chome')}
              </label>
              {peutConfigurer ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setJours((liste) => liste.filter((_, index) => index !== rang))}
                >
                  {t('actions.retirer')}
                </Button>
              ) : null}
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onFerme}>
            {t('actions.fermer')}
          </Button>
          {peutConfigurer ? (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  setJours((liste) => [
                    ...liste,
                    { id: `nouveau-${String(liste.length)}`, date: '', libelle: '', chome: true },
                  ])
                }
              >
                {t('jours.ajouter')}
              </Button>
              <Button type="button" disabled={actions.enCours} onClick={() => void enregistrer()}>
                {t('actions.enregistrer')}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
