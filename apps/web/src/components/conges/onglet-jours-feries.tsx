'use client';

import {
  aUnCalendrierNational,
  decalerDeJours,
  joursFeriesNationaux,
  LIBELLE_JOUR_FERIE_MAX,
  nomDuPays,
  type CalendrierFeriesFiche,
  type JourFerieFiche,
  type JourFerieInput,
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
import { dateFr } from '@/lib/format';
import { BadgeStatut } from '@/components/ui/badge';
import { cheminListe, useActions, useListe, type Actions } from './commun';

/**
 * Onglet « Jours fériés » de l'écran `CFG-LEA-001` (HRP-057).
 *
 * L'import d'un calendrier national **amorce** la saisie (`CA-3`) : les jours
 * créés sont des lignes ordinaires, modifiables et supprimables une à une.
 * Le catalogue ne calcule pas les fêtes lunaires — il le **dit** plutôt que
 * de proposer une liste qui aurait l'air complète, parce que personne ne
 * relit une liste qui a l'air complète.
 */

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

  /**
   * Le calendrier ouvert est **gardé en état**, et non retrouvé dans la liste
   * à chaque rendu : la liste se recharge après une écriture, et pendant ce
   * rechargement elle est vide — le dialogue se démonterait avec la saisie.
   */
  const [edition, setEdition] = React.useState<{
    calendrier: CalendrierFeriesFiche | null;
  } | null>(null);

  const ouvrir = (calendrier: CalendrierFeriesFiche | null): void => {
    actions.oublier();
    setEdition({ calendrier });
  };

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
          <Button type="button" onClick={() => ouvrir(null)}>
            {t('calendriers.ajouter')}
          </Button>
        </div>
      ) : null}

      <BandeauActions erreur={edition ? null : actions.erreur} succes={actions.succes} />

      <DataTable
        columns={colonnes}
        rows={items}
        rowKey={(ligne) => ligne.id}
        caption={t('calendriers.legende')}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={recharger}
        emptyDescription={t('calendriers.aucun')}
        rowActions={(ligne: CalendrierFeriesFiche) =>
          peutConfigurer ? (
            <BoutonsDeLigne
              statut={ligne.statut}
              enCours={actions.enCours}
              nom={ligne.nom}
              onModifier={() => ouvrir(ligne)}
              onArchiver={() => void changerStatut(ligne, 'ARCHIVED')}
              onReactiver={() => void changerStatut(ligne, 'ACTIVE')}
              onSupprimer={() => void supprimer(ligne)}
            />
          ) : (
            <Button type="button" variant="ghost" onClick={() => ouvrir(ligne)}>
              {t('calendriers.voirLesJours')}
            </Button>
          )
        }
      />

      {edition ? (
        <DialogueCalendrier
          calendrier={edition.calendrier}
          peutConfigurer={peutConfigurer}
          actions={actions}
          onFerme={() => {
            setEdition(null);
            // Une création dont les jours ont échoué existe déjà au serveur.
            if (peutConfigurer) recharger();
          }}
        />
      ) : null}
    </div>
  );
}

/** Un pont férié tient en quelques jours ; au-delà, c'est une date mal saisie. */
const JOURS_MAX_PAR_AJOUT = 31;

const AJOUT_VIDE = { nom: '', debut: '', fin: '' };

const parDate = (gauche: JourFerieFiche, droite: JourFerieFiche): number =>
  gauche.date.localeCompare(droite.date);

const nouvelleLigne = (jour: JourFerieInput): JourFerieFiche => ({
  ...jour,
  id: `nouveau-${crypto.randomUUID()}`,
});

/**
 * Un calendrier et ses jours, dans **un seul dialogue**.
 *
 * Rien ne s'écrit avant « Enregistrer », import national compris : il amorce
 * la liste à l'écran, par la fonction même du serveur.
 */
function DialogueCalendrier({
  calendrier,
  peutConfigurer,
  actions,
  onFerme,
}: {
  calendrier: CalendrierFeriesFiche | null;
  peutConfigurer: boolean;
  actions: Actions;
  onFerme: () => void;
}): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const tFeries = useTranslations('conges.feries');
  const langue = useLocale();

  // Le calendrier et ses jours sont deux écritures. Si la seconde échoue, on
  // retient ce qui existe déjà : réessayer ne crée pas un doublon.
  const [enregistre, setEnregistre] = React.useState(calendrier);
  const [nom, setNom] = React.useState(calendrier?.nom ?? '');
  const [pays, setPays] = React.useState(calendrier?.pays ?? '');
  const [jours, setJours] = React.useState<readonly JourFerieFiche[]>(calendrier?.jours ?? []);
  const [ajout, setAjout] = React.useState(AJOUT_VIDE);
  const [annee, setAnnee] = React.useState(String(new Date().getFullYear()));
  const [nonGeneres, setNonGeneres] = React.useState<readonly string[]>([]);

  const changer = (rang: number, champ: Partial<JourFerieFiche>): void =>
    setJours((liste) =>
      liste.map((ligne, index) => (index === rang ? { ...ligne, ...champ } : ligne)),
    );

  const choisirPays = (code: string): void => {
    // Un nom déduit du pays suit le pays ; un nom écrit à la main reste.
    const deduit = (valeur: string): string =>
      valeur === '' ? '' : t('calendriers.nomPropose', { pays: nomDuPays(valeur, langue) });
    if (nom === deduit(pays)) setNom(deduit(code));
    setPays(code);
    setNonGeneres([]);
  };

  // La ligne d'ajout : un nom, et un ou plusieurs jours qui se suivent.
  const dernierJour =
    ajout.debut === '' ? '' : decalerDeJours(ajout.debut, JOURS_MAX_PAR_AJOUT - 1);
  const fin = ajout.fin === '' ? ajout.debut : ajout.fin;
  const ajoutVide = ajout.nom.trim() === '' && ajout.debut === '' && ajout.fin === '';
  const ajoutPret =
    ajout.nom.trim() !== '' && ajout.debut !== '' && fin >= ajout.debut && fin <= dernierJour;

  const datesAjoutees: string[] = [];
  if (ajoutPret) {
    for (let date = ajout.debut; date <= fin; date = decalerDeJours(date, 1)) {
      datesAjoutees.push(date);
    }
  }
  const dejaPrise = datesAjoutees.find((date) => jours.some((jour) => jour.date === date));

  const avecAjout = (): readonly JourFerieFiche[] =>
    datesAjoutees.length === 0
      ? jours
      : [
          ...jours,
          ...datesAjoutees.map((date) =>
            nouvelleLigne({ date, libelle: ajout.nom.trim(), chome: true }),
          ),
        ].sort(parDate);

  const ajouter = (): void => {
    setJours(avecAjout());
    setAjout(AJOUT_VIDE);
  };

  const importer = (remplacer: boolean): void => {
    const national = joursFeriesNationaux(pays, Number(annee));
    setJours((liste) => {
      const gardes = remplacer ? liste.filter((jour) => !jour.date.startsWith(annee)) : liste;
      const prises = new Set(gardes.map((jour) => jour.date));
      const nouveaux = national.jours.filter((jour) => !prises.has(jour.date));
      return [...gardes, ...nouveaux.map(nouvelleLigne)].sort(parDate);
    });
    setNonGeneres(national.joursNonGeneres);
  };

  const incomplet =
    nom.trim() === '' ||
    pays === '' ||
    jours.some((jour) => jour.date === '' || jour.libelle.trim() === '') ||
    !(ajoutVide || ajoutPret) ||
    dejaPrise !== undefined;

  async function enregistrer(): Promise<void> {
    // Une ligne d'ajout remplie compte, même sans avoir cliqué « Ajouter ».
    const aEcrire = avecAjout();

    const ok = await actions.agir(
      async () => {
        let cible = enregistre;
        if (cible === null) {
          cible = await apiFetch<CalendrierFeriesFiche>('/calendriers-feries', {
            method: 'POST',
            body: { nom, pays },
          });
          setEnregistre(cible);
        } else if (cible.nom !== nom || cible.pays !== pays) {
          await apiFetch(`/calendriers-feries/${cible.id}`, {
            method: 'PATCH',
            body: { nom, pays },
          });
          setEnregistre({ ...cible, nom, pays });
        }

        const inchanges = calendrier ? aEcrire === calendrier.jours : aEcrire.length === 0;
        if (!inchanges) {
          await apiFetch(`/calendriers-feries/${cible.id}/jours`, {
            method: 'PUT',
            body: { jours: aEcrire.map(({ date, libelle, chome }) => ({ date, libelle, chome })) },
          });
        }
      },
      calendrier ? t('succes.modifie') : t('succes.cree'),
    );

    if (ok) onFerme();
  }

  const catalogue = aUnCalendrierNational(pays);

  return (
    <Dialog open onOpenChange={(etat) => !etat && onFerme()}>
      <DialogContent className="max-w-4xl" closeLabel={t('dialogue.fermer')}>
        <DialogHeader>
          <DialogTitle>
            {!peutConfigurer
              ? t('jours.titre', { nom })
              : calendrier
                ? t('calendriers.titreEdition')
                : t('calendriers.titreCreation')}
          </DialogTitle>
          <DialogDescription>{t('calendriers.description')}</DialogDescription>
        </DialogHeader>

        <BandeauActions erreur={actions.erreur} succes={null} />

        <div className="max-h-[65vh] space-y-4 overflow-y-auto p-1">
          {peutConfigurer ? (
            <>
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField id="calendrier-pays" label={t('champs.pays')} required>
                  <SelecteurPays value={pays} onChange={choisirPays} />
                </FormField>
                <FormField id="calendrier-nom" label={t('champs.nom')} required>
                  <Input value={nom} onChange={(evenement) => setNom(evenement.target.value)} />
                </FormField>
                <ChampCode
                  id="calendrier-code"
                  chemin="/calendriers-feries/prochain-code"
                  valeur={enregistre?.code}
                />
              </div>

              <fieldset className="border-border-soft space-y-3 rounded-xl border p-4">
                <legend className="px-1 text-sm font-semibold">{t('jours.ajouterTitre')}</legend>
                <div className="grid items-end gap-3 sm:grid-cols-[1fr_10rem_10rem_auto]">
                  <FormField id="ferie-nom" label={t('jours.nom')} required>
                    <Input
                      maxLength={LIBELLE_JOUR_FERIE_MAX}
                      value={ajout.nom}
                      onChange={(evenement) => setAjout({ ...ajout, nom: evenement.target.value })}
                    />
                  </FormField>
                  <FormField id="ferie-debut" label={t('jours.du')} required>
                    <Input
                      type="date"
                      value={ajout.debut}
                      onChange={(evenement) =>
                        setAjout({ ...ajout, debut: evenement.target.value })
                      }
                    />
                  </FormField>
                  <FormField id="ferie-fin" label={t('jours.au')}>
                    <Input
                      type="date"
                      {...(ajout.debut === '' ? {} : { min: ajout.debut, max: dernierJour })}
                      value={ajout.fin}
                      onChange={(evenement) => setAjout({ ...ajout, fin: evenement.target.value })}
                    />
                  </FormField>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!ajoutPret || dejaPrise !== undefined}
                    onClick={ajouter}
                  >
                    {t('jours.ajouter')}
                  </Button>
                </div>
                <p role="status" className="text-muted-foreground text-xs">
                  {dejaPrise !== undefined
                    ? t('jours.dejaPrise', { date: dateFr(dejaPrise) })
                    : ajoutVide || ajoutPret
                      ? t('jours.aideAjout')
                      : t('jours.ajoutIncomplet')}
                </p>
              </fieldset>

              {catalogue ? (
                <div className="flex flex-wrap items-end gap-2">
                  <FormField id="import-annee" label={t('champs.annee')} required>
                    <Select
                      value={annee}
                      onChange={(evenement) => setAnnee(evenement.target.value)}
                    >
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
                  <Button type="button" variant="outline" onClick={() => importer(false)}>
                    {t('jours.importer')}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => importer(true)}>
                    {t('jours.remplacer')}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}

          {nonGeneres.length > 0 ? (
            <p
              role="note"
              className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm"
            >
              {t('jours.nonGeneres', {
                fetes: nonGeneres
                  .map((cle) => tFeries(cle.replace('conges.feries.', '')))
                  .join(', '),
              })}
            </p>
          ) : null}

          {jours.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('jours.aucun')}</p>
          ) : (
            <div className="border-border-soft rounded-lg border">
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
                          onChange={(evenement) =>
                            changer(rang, { libelle: evenement.target.value })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <input
                          type="checkbox"
                          aria-label={t('champs.chome')}
                          disabled={!peutConfigurer}
                          checked={jour.chome}
                          onChange={(evenement) =>
                            changer(rang, { chome: evenement.target.checked })
                          }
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
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onFerme}>
            {peutConfigurer ? t('actions.annuler') : t('actions.fermer')}
          </Button>
          {peutConfigurer ? (
            <Button
              type="button"
              disabled={actions.enCours || incomplet}
              onClick={() => void enregistrer()}
            >
              {t('actions.enregistrer')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
