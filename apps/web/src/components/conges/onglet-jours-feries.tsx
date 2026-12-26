'use client';

import {
  aUnCalendrierNational,
  nomDuPays,
  type CalendrierFeriesFiche,
  type ImportCalendrierResultat,
  type JourFerieFiche,
} from '@hrp/shared';
import { useLocale, useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { ChampCode } from '@/components/common/champ-code';
import { FormField } from '@/components/common/form-field';
import { SelecteurPays } from '@/components/common/lieu';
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
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { apiFetch } from '@/lib/api';
import { BadgeStatut } from '@/components/ui/badge';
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
  nom: string;
  pays: string;
}

const VIDE: SaisieCalendrier = { nom: '', pays: '' };

export function OngletJoursFeries({
  peutConfigurer,
  inclureArchives,
}: {
  peutConfigurer: boolean;
  inclureArchives: boolean;
}): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const tErreurs = useTranslations('erreurs');
  const langue = useLocale();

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
          body: saisie,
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
    { key: 'pays', header: t('colonnes.pays'), cell: (ligne) => nomDuPays(ligne.pays, langue) },
    {
      key: 'jours',
      header: t('colonnes.jours'),
      align: 'right',
      cell: (ligne) => ligne.jours.length,
    },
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
                    saisie: { nom: ligne.nom, pays: ligne.pays },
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
            <FormField id="calendrier-pays" label={t('champs.pays')} required>
              <SelecteurPays
                value={edition?.saisie.pays ?? ''}
                onChange={(pays) =>
                  setEdition((p) => {
                    if (!p) return p;
                    // Un nom déduit du pays suit le pays ; un nom écrit à la main reste.
                    const deduit = (code: string): string =>
                      code === ''
                        ? ''
                        : t('calendriers.nomPropose', { pays: nomDuPays(code, langue) });
                    const nom =
                      p.saisie.nom === deduit(p.saisie.pays) ? deduit(pays) : p.saisie.nom;
                    return { ...p, saisie: { nom, pays } };
                  })
                }
              />
            </FormField>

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

            {edition ? (
              <ChampCode
                id="calendrier-code"
                chemin="/calendriers-feries/prochain-code"
                valeur={edition.calendrier?.code}
              />
            ) : null}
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
  const langue = useLocale();

  // Le dialogue tient sa propre liste : elle naît du calendrier passé en
  // propriété et se remonte par la clé, jamais par un effet de
  // synchronisation — un effet écraserait la saisie en cours.
  const [jours, setJours] = React.useState<JourFerieFiche[]>([...calendrier.jours]);
  const [annee, setAnnee] = React.useState(String(new Date().getFullYear()));
  const [nonGeneres, setNonGeneres] = React.useState<readonly string[]>([]);

  const actions = useActions(() => undefined, t, tErreurs);

  const changer = (rang: number, champ: Partial<JourFerieFiche>): void =>
    setJours((liste) =>
      liste.map((ligne, index) => (index === rang ? { ...ligne, ...champ } : ligne)),
    );
  const incomplet = jours.some((jour) => jour.date === '' || jour.libelle.trim() === '');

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
      <DialogContent className="max-w-2xl" closeLabel={t('dialogue.fermer')}>
        <DialogHeader>
          <DialogTitle>{t('jours.titre', { nom: calendrier.nom })}</DialogTitle>
          <DialogDescription>{t('jours.description')}</DialogDescription>
        </DialogHeader>

        <BandeauActions erreur={actions.erreur} succes={actions.succes} />

        {peutConfigurer ? (
          <div className="flex flex-wrap items-end gap-2">
            <FormField id="import-annee" label={t('champs.annee')}>
              <Select value={annee} onChange={(evenement) => setAnnee(evenement.target.value)}>
                {[-1, 0, 1, 2].map((ecart) => {
                  const valeur = String(new Date().getFullYear() + ecart);
                  return (
                    <option key={valeur} value={valeur}>
                      {valeur}
                    </option>
                  );
                })}
              </Select>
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
            {t('jours.sansCatalogue', { pays: nomDuPays(calendrier.pays, langue) })}
          </p>
        )}

        {nonGeneres.length > 0 ? (
          <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
            {t('jours.nonGeneres', {
              fetes: nonGeneres.map((cle) => tFeries(cle.replace('conges.feries.', ''))).join(', '),
            })}
          </p>
        ) : null}

        {jours.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('jours.aucun')}</p>
        ) : (
          <div className="border-border-soft max-h-80 overflow-y-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('champs.date')}</TableHead>
                  <TableHead>{t('champs.titre')}</TableHead>
                  <TableHead>{t('champs.chome')}</TableHead>
                  {peutConfigurer ? (
                    <TableHead>
                      <span className="sr-only">{t('colonnes.actions')}</span>
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {jours.map((jour, rang) => (
                  <TableRow key={jour.id}>
                    <TableCell>
                      <Input
                        type="date"
                        className="w-40"
                        aria-label={t('champs.date')}
                        disabled={!peutConfigurer}
                        value={jour.date}
                        onChange={(evenement) => changer(rang, { date: evenement.target.value })}
                      />
                    </TableCell>
                    <TableCell className="w-full">
                      <Input
                        aria-label={t('champs.titre')}
                        disabled={!peutConfigurer}
                        value={jour.libelle}
                        onChange={(evenement) => changer(rang, { libelle: evenement.target.value })}
                      />
                    </TableCell>
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={t('champs.chome')}
                        disabled={!peutConfigurer}
                        checked={jour.chome}
                        onChange={(evenement) => changer(rang, { chome: evenement.target.checked })}
                      />
                    </TableCell>
                    {peutConfigurer ? (
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() =>
                            setJours((liste) => liste.filter((_, index) => index !== rang))
                          }
                        >
                          {t('actions.retirer')}
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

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
                    { id: `nouveau-${crypto.randomUUID()}`, date: '', libelle: '', chome: true },
                  ])
                }
              >
                {t('jours.ajouter')}
              </Button>
              <Button
                type="button"
                disabled={actions.enCours || incomplet}
                onClick={() => void enregistrer()}
              >
                {t('actions.enregistrer')}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
