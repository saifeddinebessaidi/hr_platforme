'use client';

import {
  CHAMP_TYPES,
  type ChampPersonnaliseFiche,
  type ChampType,
  type ConfigurationChampsEmploye,
} from '@hrp/shared';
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
import { cheminListe, useActions, useListe, useRessource } from './commun';
import { BandeauActions, BoutonsDeLigne } from './elements';

/**
 * Onglet « Champs » de l'écran `CFG-SET-001` (HRP-035).
 *
 * Deux blocs, et l'ordre n'est pas indifférent : les **champs personnalisés**
 * d'abord — ce que l'entreprise ajoute au dossier —, puis les **champs
 * modifiables par l'employé**, qui disent qui peut y toucher. Le second lit
 * le premier : un champ personnalisé déclaré modifiable apparaît dans la
 * liste ouverte sans qu'on le recoche ailleurs.
 *
 * **Rien ici ne protège quoi que ce soit.** Une case décochée ne ferme pas un
 * champ : c'est le serveur qui refuse (`TST-002`), et l'écran le dit en toutes
 * lettres plutôt que de laisser croire le contraire. Les champs réservés aux
 * RH ne sont même pas proposés — non pour les cacher, mais parce qu'une case
 * qu'on peut cocher et que le serveur refuse ensuite est une case menteuse.
 */

interface Saisie {
  code: string;
  libelle: string;
  type: ChampType;
  obligatoire: boolean;
  sensible: boolean;
  modifiableParEmploye: boolean;
  valeurs: string;
  ordre: string;
}

const VIDE: Saisie = {
  code: '',
  libelle: '',
  type: 'TEXT',
  obligatoire: false,
  sensible: false,
  modifiableParEmploye: false,
  valeurs: '',
  ordre: '0',
};

/** Une valeur par ligne : c'est ainsi qu'on les relit, et qu'on les recopie. */
function lignes(valeurs: string): string[] {
  return valeurs
    .split('\n')
    .map((ligne) => ligne.trim())
    .filter((ligne) => ligne.length > 0);
}

export function OngletChamps({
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
  const { chargement, items, erreur } = useListe<ChampPersonnaliseFiche>(
    cheminListe('champs-personnalises', inclureArchives),
    version,
  );
  const actions = useActions(recharger, t, tErreurs);

  const [edition, setEdition] = React.useState<{
    champ: ChampPersonnaliseFiche | null;
    saisie: Saisie;
  } | null>(null);

  async function enregistrer(): Promise<void> {
    if (!edition) return;
    const { champ, saisie } = edition;

    const valeurs = lignes(saisie.valeurs);
    const corps = {
      libelle: saisie.libelle,
      obligatoire: saisie.obligatoire,
      sensible: saisie.sensible,
      modifiableParEmploye: saisie.modifiableParEmploye,
      ordre: Number(saisie.ordre) || 0,
      ...(champ ? {} : { code: saisie.code, type: saisie.type }),
      ...((champ ? champ.type : saisie.type) === 'LIST' ? { valeursPossibles: valeurs } : {}),
    };

    const ok = await actions.agir(
      () =>
        apiFetch(champ ? `/champs-personnalises/${champ.id}` : '/champs-personnalises', {
          method: champ ? 'PATCH' : 'POST',
          body: corps,
        }),
      champ ? t('succes.modifie') : t('succes.cree'),
    );

    if (ok) setEdition(null);
  }

  const changerStatut = (champ: ChampPersonnaliseFiche, statut: 'ACTIVE' | 'ARCHIVED') =>
    actions.agir(
      () =>
        apiFetch(`/champs-personnalises/${champ.id}/statut`, {
          method: 'PATCH',
          body: { statut },
        }),
      statut === 'ARCHIVED' ? t('succes.archive') : t('succes.reactive'),
    );

  const supprimer = (champ: ChampPersonnaliseFiche) =>
    actions.agir(
      () => apiFetch(`/champs-personnalises/${champ.id}`, { method: 'DELETE' }),
      t('succes.supprime'),
    );

  const colonnes: readonly DataTableColumn<ChampPersonnaliseFiche>[] = [
    { key: 'code', header: t('colonnes.code'), cell: (ligne) => ligne.code },
    { key: 'libelle', header: t('colonnes.libelle'), cell: (ligne) => ligne.libelle },
    {
      key: 'type',
      header: t('colonnes.type'),
      cell: (ligne) => t(`types.${ligne.type.toLowerCase()}`),
    },
    {
      key: 'acces',
      header: t('colonnes.acces'),
      cell: (ligne) =>
        ligne.sensible
          ? t('champsPersonnalises.confidentiel')
          : ligne.modifiableParEmploye
            ? t('champsPersonnalises.ouvertEmploye')
            : t('champsPersonnalises.lectureSeule'),
    },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      cell: (ligne) => t(`statuts.${ligne.statut.toLowerCase()}`),
    },
  ];

  const typeEnCours = edition?.champ?.type ?? edition?.saisie.type ?? 'TEXT';

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        {peutConfigurer ? (
          <div className="flex justify-end">
            <Button type="button" onClick={() => setEdition({ champ: null, saisie: VIDE })}>
              {t('champsPersonnalises.ajouter')}
            </Button>
          </div>
        ) : null}

        {/* Le bandeau se tait derrière une boîte modale : rendu là, il serait
            invisible et retiré de l'arbre d'accessibilité. */}
        <BandeauActions erreur={edition ? null : actions.erreur} succes={actions.succes} />

        <DataTable
          columns={colonnes}
          rows={items}
          rowKey={(ligne) => ligne.id}
          caption={t('champsPersonnalises.legende')}
          loading={chargement}
          errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
          onRetry={recharger}
          emptyDescription={t('champsPersonnalises.aucun')}
          {...(peutConfigurer
            ? {
                rowActions: (ligne: ChampPersonnaliseFiche) => (
                  <BoutonsDeLigne
                    statut={ligne.statut}
                    enCours={actions.enCours}
                    nom={ligne.libelle}
                    onModifier={() =>
                      setEdition({
                        champ: ligne,
                        saisie: {
                          code: ligne.code,
                          libelle: ligne.libelle,
                          type: ligne.type,
                          obligatoire: ligne.obligatoire,
                          sensible: ligne.sensible,
                          modifiableParEmploye: ligne.modifiableParEmploye,
                          valeurs: ligne.valeursPossibles.join('\n'),
                          ordre: String(ligne.ordre),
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
      </section>

      <ChampsModifiables peutConfigurer={peutConfigurer} champsPersonnalises={items} />

      <Dialog open={edition !== null} onOpenChange={(ouvert) => !ouvert && setEdition(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>
              {edition?.champ
                ? t('champsPersonnalises.titreEdition')
                : t('champsPersonnalises.titreCreation')}
            </DialogTitle>
            <DialogDescription>{t('champsPersonnalises.description')}</DialogDescription>
          </DialogHeader>

          <BandeauActions erreur={actions.erreur} succes={null} />

          <div className="space-y-3">
            {edition?.champ ? null : (
              <>
                <FormField
                  id="champ-code"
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

                {/* Le type ne se change plus ensuite : les valeurs déjà
                    enregistrées ne se revalident pas. */}
                <FormField
                  id="champ-type"
                  label={t('champs.type')}
                  hint={t('champs.aideType')}
                  required
                >
                  <select
                    id="champ-type"
                    className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm"
                    value={edition?.saisie.type ?? 'TEXT'}
                    onChange={(evenement) =>
                      setEdition((p) =>
                        p
                          ? {
                              ...p,
                              saisie: { ...p.saisie, type: evenement.target.value as ChampType },
                            }
                          : p,
                      )
                    }
                  >
                    {CHAMP_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`types.${type.toLowerCase()}`)}
                      </option>
                    ))}
                  </select>
                </FormField>
              </>
            )}

            <FormField id="champ-libelle" label={t('champs.libelle')} required>
              <Input
                value={edition?.saisie.libelle ?? ''}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p ? { ...p, saisie: { ...p.saisie, libelle: evenement.target.value } } : p,
                  )
                }
              />
            </FormField>

            {typeEnCours === 'LIST' ? (
              <FormField
                id="champ-valeurs"
                label={t('champs.valeursPossibles')}
                hint={t('champs.aideValeurs')}
                required
              >
                <textarea
                  id="champ-valeurs"
                  rows={4}
                  className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
                  value={edition?.saisie.valeurs ?? ''}
                  onChange={(evenement) =>
                    setEdition((p) =>
                      p ? { ...p, saisie: { ...p.saisie, valeurs: evenement.target.value } } : p,
                    )
                  }
                />
              </FormField>
            ) : null}

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={edition?.saisie.obligatoire ?? false}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p
                      ? { ...p, saisie: { ...p.saisie, obligatoire: evenement.target.checked } }
                      : p,
                  )
                }
              />
              {t('champs.obligatoire')}
            </label>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={edition?.saisie.sensible ?? false}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p
                      ? {
                          ...p,
                          saisie: {
                            ...p.saisie,
                            sensible: evenement.target.checked,
                            // Confidentiel et ouvert à l'employé s'excluent :
                            // le serveur le refuse, l'écran évite de le
                            // proposer plutôt que de laisser composer un
                            // formulaire qui sera rejeté.
                            modifiableParEmploye: evenement.target.checked
                              ? false
                              : p.saisie.modifiableParEmploye,
                          },
                        }
                      : p,
                  )
                }
              />
              <span>
                {t('champs.sensible')}
                <span className="text-muted-foreground block text-xs">
                  {t('champs.aideSensible')}
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={edition?.saisie.sensible ?? false}
                checked={edition?.saisie.modifiableParEmploye ?? false}
                onChange={(evenement) =>
                  setEdition((p) =>
                    p
                      ? {
                          ...p,
                          saisie: {
                            ...p.saisie,
                            modifiableParEmploye: evenement.target.checked,
                          },
                        }
                      : p,
                  )
                }
              />
              <span>
                {t('champs.modifiableParEmploye')}
                <span className="text-muted-foreground block text-xs">
                  {t('champs.aideModifiable')}
                </span>
              </span>
            </label>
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

/**
 * Liste blanche des champs standard (`RG-EMP-04`).
 *
 * Elle s'enregistre **en entier**, comme l'API la veut : l'écran montre un
 * état complet, et un envoi par delta décrirait un geste que personne n'a
 * fait.
 */
function ChampsModifiables({
  peutConfigurer,
  champsPersonnalises,
}: {
  peutConfigurer: boolean;
  champsPersonnalises: readonly ChampPersonnaliseFiche[];
}): React.JSX.Element {
  const t = useTranslations('parametres');
  const tErreurs = useTranslations('erreurs');

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);
  const { valeur: configuration } = useRessource<ConfigurationChampsEmploye>(
    '/champs-modifiables-employe',
    version,
  );

  const actions = useActions(recharger, t, tErreurs);
  const [coches, setCoches] = React.useState<readonly string[] | null>(null);

  // La case cochée est locale tant qu'on n'a pas enregistré ; le serveur reste
  // la référence dès qu'il a répondu.
  const ouverts = coches ?? configuration?.champsModifiables ?? [];
  const ouvrables = configuration?.ouvrables ?? [];
  const reserves = configuration?.reservesRh ?? [];

  const basculer = (champ: string): void =>
    setCoches(
      ouverts.includes(champ)
        ? ouverts.filter((autre) => autre !== champ)
        : [...ouverts, champ].sort(),
    );

  const enregistrer = (): Promise<boolean> =>
    actions.agir(
      () => apiFetch('/champs-modifiables-employe', { method: 'PUT', body: { champs: ouverts } }),
      t('succes.champsEnregistres'),
    );

  const ouvertsPersonnalises = champsPersonnalises.filter(
    (champ) => champ.statut === 'ACTIVE' && champ.modifiableParEmploye,
  );

  return (
    <section className="space-y-4" aria-labelledby="titre-champs-modifiables">
      <div className="space-y-1">
        <h2 id="titre-champs-modifiables" className="text-lg font-semibold">
          {t('modifiables.titre')}
        </h2>
        <p className="text-muted-foreground text-sm">{t('modifiables.description')}</p>
      </div>

      <BandeauActions erreur={actions.erreur} succes={actions.succes} />

      <fieldset className="space-y-2" disabled={!peutConfigurer}>
        <legend className="sr-only">{t('modifiables.legende')}</legend>

        <div className="grid gap-2 sm:grid-cols-2">
          {ouvrables.map((champ) => (
            <label key={champ} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={ouverts.includes(champ)}
                onChange={() => basculer(champ)}
              />
              {t(`nomsChamps.${champ}`)}
            </label>
          ))}
        </div>
      </fieldset>

      {/*
        Les champs personnalisés ouverts ne sont pas des cases à cocher ici :
        leur ouverture se décide sur le champ lui-même, au-dessus. Les répéter
        en cases donnerait deux endroits où dire la même chose, et un jour deux
        réponses différentes. Ils sont **rappelés**, pour que la liste ouverte
        se lise d'un seul coup d'œil.
      */}
      {ouvertsPersonnalises.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('modifiables.personnalises', {
            champs: ouvertsPersonnalises.map((champ) => champ.libelle).join(', '),
          })}
        </p>
      ) : null}

      {/*
        Les champs réservés sont **nommés**, pas masqués : un administrateur
        qui ne trouve pas « salaire » dans la liste conclut à une panne, alors
        qu'il s'agit d'une décision — celle de `RG-EMP-04`.
      */}
      <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
        {t('modifiables.reserves', {
          champs: reserves.map((champ) => t(`nomsChamps.${champ}`)).join(', '),
        })}
      </p>

      <p className="text-muted-foreground text-xs">{t('modifiables.rappel')}</p>

      {peutConfigurer ? (
        <div className="flex justify-end">
          <Button type="button" disabled={actions.enCours} onClick={() => void enregistrer()}>
            {t('modifiables.enregistrer')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
