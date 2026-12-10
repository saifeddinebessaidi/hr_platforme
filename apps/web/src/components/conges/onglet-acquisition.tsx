'use client';

import {
  CIBLES_REGLE,
  MODES_ACQUISITION,
  type ApercuImpactRegle,
  type CibleRegle,
  type DepartementFiche,
  type GradeFiche,
  type RegleAcquisitionFiche,
  type SiteFiche,
  type TypeCongeFiche,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { FormField } from '@/components/common/form-field';
import { BandeauActions } from '@/components/organisation/elements';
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
import {
  cheminListe,
  enJours,
  messageDErreur,
  moyenneEnJours,
  useActions,
  useListe,
} from './commun';

/**
 * Onglet « Acquisition » de l'écran `CFG-LEA-001` (HRP-057).
 *
 * **Rien ne s'enregistre sans aperçu** (`CA-1`). Modifier une règle change le
 * droit de tout le monde : l'écran demande d'abord au serveur ce que la règle
 * changerait — combien de dossiers, quelle variation moyenne — et n'ouvre le
 * bouton de confirmation qu'ensuite. C'est la différence entre un paramétrage
 * maîtrisé et une mauvaise surprise en fin d'année.
 *
 * Il n'y a **pas de bouton « modifier »** sur une version : une règle ne se
 * corrige pas, elle se remplace par une version portant sa date d'effet
 * (`HRP-056`, CA-2). L'historique se lit, il ne se réécrit pas.
 */

interface Saisie {
  cible: CibleRegle;
  cibleId: string;
  mode: (typeof MODES_ACQUISITION)[number];
  valeurJours: string;
  bareme: { ansMin: string; jours: string }[];
  dateEffet: string;
}

const VIDE: Saisie = {
  cible: 'TOUS',
  cibleId: '',
  mode: 'FORFAIT_ANNUEL',
  valeurJours: '',
  bareme: [{ ansMin: '0', jours: '' }],
  dateEffet: new Date().toISOString().slice(0, 10),
};

export function OngletAcquisition({
  peutConfigurer,
}: {
  peutConfigurer: boolean;
}): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const tErreurs = useTranslations('erreurs');

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);

  const types = useListe<TypeCongeFiche>(cheminListe('conges/types', true), 0);
  const sites = useListe<SiteFiche>(cheminListe('sites', false), 0);
  const departements = useListe<DepartementFiche>(cheminListe('departements', false), 0);
  const grades = useListe<GradeFiche>(cheminListe('grades', false), 0);

  const [typeId, setTypeId] = React.useState('');
  const typeChoisi = typeId || types.items[0]?.id || '';

  const regles = useListe<RegleAcquisitionFiche>(
    typeChoisi === '' ? '/conges/types' : `/conges/regles?typeCongeId=${typeChoisi}`,
    version,
  );
  const actions = useActions(recharger, t, tErreurs);

  const [saisie, setSaisie] = React.useState<Saisie | null>(null);
  const [apercu, setApercu] = React.useState<ApercuImpactRegle | null>(null);
  const [erreurApercu, setErreurApercu] = React.useState<string | null>(null);

  /** Le corps envoyé au serveur, en demi-journées. */
  const corpsDe = (valeurs: Saisie) => ({
    typeCongeId: typeChoisi,
    cible: valeurs.cible,
    cibleId: valeurs.cible === 'TOUS' ? null : valeurs.cibleId,
    mode: valeurs.mode,
    valeurDemiJournees:
      valeurs.mode === 'ANCIENNETE' ? 0 : Math.round(Number(valeurs.valeurJours || '0') * 2),
    bareme:
      valeurs.mode === 'ANCIENNETE'
        ? valeurs.bareme.map((palier) => ({
            ansMin: Number(palier.ansMin || '0'),
            demiJournees: Math.round(Number(palier.jours || '0') * 2),
          }))
        : [],
    dateEffet: valeurs.dateEffet,
  });

  /**
   * Demande l'aperçu. Le bouton de confirmation n'apparaît qu'après : un
   * aperçu qu'on peut sauter n'est pas un aperçu.
   */
  async function simuler(): Promise<void> {
    if (!saisie) return;
    setErreurApercu(null);
    setApercu(null);
    try {
      setApercu(
        await apiFetch<ApercuImpactRegle>('/conges/regles/simuler', {
          method: 'POST',
          body: corpsDe(saisie),
        }),
      );
    } catch (cause) {
      setErreurApercu(messageDErreur(cause, t, tErreurs));
    }
  }

  async function confirmer(): Promise<void> {
    if (!saisie) return;
    const ok = await actions.agir(
      () => apiFetch('/conges/regles', { method: 'POST', body: corpsDe(saisie) }),
      t('succes.versionCreee'),
    );
    if (ok) {
      setSaisie(null);
      setApercu(null);
    }
  }

  const nomDeCible = (cible: CibleRegle, cibleId: string | null): string => {
    if (cible === 'TOUS' || cibleId === null) return t('cibles.tous');
    const liste =
      cible === 'SITE' ? sites.items : cible === 'DEPARTEMENT' ? departements.items : grades.items;
    const trouve = liste.find((ligne) => ligne.id === cibleId);
    return t('cibles.nommee', {
      cible: t(`cibles.${cible.toLowerCase()}`),
      nom: trouve?.nom ?? t('cibles.inconnue'),
    });
  };

  const colonnes: readonly DataTableColumn<RegleAcquisitionFiche>[] = [
    { key: 'dateEffet', header: t('colonnes.dateEffet'), cell: (ligne) => ligne.dateEffet },
    {
      key: 'version',
      header: t('colonnes.version'),
      align: 'right',
      cell: (ligne) => ligne.version,
    },
    {
      key: 'cible',
      header: t('colonnes.cible'),
      cell: (ligne) => nomDeCible(ligne.cible, ligne.cibleId),
    },
    {
      key: 'mode',
      header: t('colonnes.mode'),
      cell: (ligne) => t(`modes.${ligne.mode.toLowerCase()}`),
    },
    {
      key: 'valeur',
      header: t('colonnes.valeur'),
      cell: (ligne) =>
        ligne.mode === 'ANCIENNETE'
          ? ligne.bareme
              .map((palier) =>
                t('bareme.palier', {
                  ans: palier.ansMin,
                  jours: enJours(palier.demiJournees),
                }),
              )
              .join(' · ')
          : t(ligne.mode === 'MENSUEL' ? 'valeurs.parMois' : 'valeurs.parAn', {
              jours: enJours(ligne.valeurDemiJournees),
            }),
    },
  ];

  const cibles = saisie
    ? saisie.cible === 'SITE'
      ? sites.items
      : saisie.cible === 'DEPARTEMENT'
        ? departements.items
        : grades.items
    : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <FormField id="acquisition-type" label={t('champs.typeConge')}>
          <select
            id="acquisition-type"
            className="border-input bg-background h-9 rounded-md border px-3 text-sm"
            value={typeChoisi}
            onChange={(evenement) => setTypeId(evenement.target.value)}
          >
            {types.items.map((type) => (
              <option key={type.id} value={type.id}>
                {type.libelle}
              </option>
            ))}
          </select>
        </FormField>

        {peutConfigurer && typeChoisi !== '' ? (
          <Button
            type="button"
            onClick={() => {
              setApercu(null);
              setErreurApercu(null);
              setSaisie(VIDE);
            }}
          >
            {t('acquisition.ajouter')}
          </Button>
        ) : null}
      </div>

      <BandeauActions erreur={saisie ? null : actions.erreur} succes={actions.succes} />

      {types.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('acquisition.sansType')}</p>
      ) : (
        <DataTable
          columns={colonnes}
          rows={typeChoisi === '' ? [] : regles.items}
          rowKey={(ligne) => ligne.id}
          caption={t('acquisition.legende')}
          loading={regles.chargement}
          errorCode={regles.erreur === 'RESEAU' ? 'INTERNAL_ERROR' : regles.erreur}
          onRetry={recharger}
          emptyDescription={t('acquisition.aucune')}
        />
      )}

      <Dialog open={saisie !== null} onOpenChange={(ouvert) => !ouvert && setSaisie(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>{t('acquisition.titreCreation')}</DialogTitle>
            <DialogDescription>{t('acquisition.description')}</DialogDescription>
          </DialogHeader>

          <BandeauActions erreur={actions.erreur ?? erreurApercu} succes={null} />

          <div className="space-y-3">
            <FormField id="regle-cible" label={t('champs.cible')} hint={t('champs.aideCible')}>
              <select
                id="regle-cible"
                className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                value={saisie?.cible ?? 'TOUS'}
                onChange={(evenement) => {
                  setApercu(null);
                  setSaisie((p) =>
                    p ? { ...p, cible: evenement.target.value as CibleRegle, cibleId: '' } : p,
                  );
                }}
              >
                {CIBLES_REGLE.map((cible) => (
                  <option key={cible} value={cible}>
                    {t(`cibles.${cible.toLowerCase()}`)}
                  </option>
                ))}
              </select>
            </FormField>

            {saisie && saisie.cible !== 'TOUS' ? (
              <FormField id="regle-cible-id" label={t('champs.population')} required>
                <select
                  id="regle-cible-id"
                  className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                  value={saisie.cibleId}
                  onChange={(evenement) => {
                    setApercu(null);
                    setSaisie((p) => (p ? { ...p, cibleId: evenement.target.value } : p));
                  }}
                >
                  <option value="">{t('champs.choisir')}</option>
                  {cibles.map((ligne) => (
                    <option key={ligne.id} value={ligne.id}>
                      {ligne.nom}
                    </option>
                  ))}
                </select>
              </FormField>
            ) : null}

            <FormField id="regle-mode" label={t('champs.mode')}>
              <select
                id="regle-mode"
                className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                value={saisie?.mode ?? 'FORFAIT_ANNUEL'}
                onChange={(evenement) => {
                  setApercu(null);
                  setSaisie((p) =>
                    p ? { ...p, mode: evenement.target.value as Saisie['mode'] } : p,
                  );
                }}
              >
                {MODES_ACQUISITION.map((mode) => (
                  <option key={mode} value={mode}>
                    {t(`modes.${mode.toLowerCase()}`)}
                  </option>
                ))}
              </select>
            </FormField>

            {saisie?.mode === 'ANCIENNETE' ? (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{t('acquisition.legendeBareme')}</legend>
                {saisie.bareme.map((palier, rang) => (
                  <div key={rang} className="flex items-end gap-2">
                    <FormField id={`palier-ans-${String(rang)}`} label={t('champs.ansMin')}>
                      <Input
                        type="number"
                        min={0}
                        value={palier.ansMin}
                        onChange={(evenement) => {
                          setApercu(null);
                          setSaisie((p) =>
                            p ? majPalier(p, rang, { ansMin: evenement.target.value }) : p,
                          );
                        }}
                      />
                    </FormField>
                    <FormField id={`palier-jours-${String(rang)}`} label={t('champs.jours')}>
                      <Input
                        type="number"
                        min={0}
                        step={0.5}
                        value={palier.jours}
                        onChange={(evenement) => {
                          setApercu(null);
                          setSaisie((p) =>
                            p ? majPalier(p, rang, { jours: evenement.target.value }) : p,
                          );
                        }}
                      />
                    </FormField>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setSaisie((p) =>
                      p ? { ...p, bareme: [...p.bareme, { ansMin: '', jours: '' }] } : p,
                    )
                  }
                >
                  {t('acquisition.ajouterPalier')}
                </Button>
              </fieldset>
            ) : (
              <FormField
                id="regle-valeur"
                label={t(saisie?.mode === 'MENSUEL' ? 'champs.joursParMois' : 'champs.joursParAn')}
                required
              >
                <Input
                  type="number"
                  min={0}
                  step={0.5}
                  value={saisie?.valeurJours ?? ''}
                  onChange={(evenement) => {
                    setApercu(null);
                    setSaisie((p) => (p ? { ...p, valeurJours: evenement.target.value } : p));
                  }}
                />
              </FormField>
            )}

            <FormField
              id="regle-date"
              label={t('champs.dateEffet')}
              hint={t('champs.aideDateEffet')}
              required
            >
              <Input
                type="date"
                value={saisie?.dateEffet ?? ''}
                onChange={(evenement) => {
                  setApercu(null);
                  setSaisie((p) => (p ? { ...p, dateEffet: evenement.target.value } : p));
                }}
              />
            </FormField>

            {apercu ? <Apercu apercu={apercu} /> : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setSaisie(null)}>
              {t('actions.annuler')}
            </Button>
            {apercu ? (
              <Button type="button" disabled={actions.enCours} onClick={() => void confirmer()}>
                {t('actions.confirmer')}
              </Button>
            ) : (
              <Button type="button" onClick={() => void simuler()}>
                {t('actions.apercu')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function majPalier(
  saisie: Saisie,
  rang: number,
  champ: Partial<{ ansMin: string; jours: string }>,
) {
  return {
    ...saisie,
    bareme: saisie.bareme.map((palier, index) =>
      index === rang ? { ...palier, ...champ } : palier,
    ),
  };
}

/** L'aperçu d'impact (`CA-1`) et l'arbitrage des chevauchements (`CA-6`). */
function Apercu({ apercu }: { apercu: ApercuImpactRegle }): React.JSX.Element {
  const t = useTranslations('conges.parametres');

  return (
    <div
      role="status"
      className="border-border bg-muted/40 space-y-1 rounded-md border px-3 py-2 text-sm"
    >
      <p className="font-medium">{t('apercu.titre')}</p>
      <p>{t('apercu.concernes', { nombre: apercu.employesConcernes })}</p>
      <p>
        {t('apercu.variation', {
          jours: moyenneEnJours(apercu.variationMoyenneCentiemes),
          impactes: apercu.employesImpactes,
        })}
      </p>

      {apercu.remplaceUneVersionDuMemeJour ? <p>{t('apercu.memeJour')}</p> : null}

      {apercu.supplanteePar.map((cible) => (
        <p key={`${cible.cible}:${cible.cibleId ?? ''}`}>
          {t('apercu.supplanteePar', {
            cible: t(`cibles.${cible.cible.toLowerCase()}`),
            nom: cible.libelle ?? '—',
          })}
        </p>
      ))}
      {apercu.supplante.map((cible) => (
        <p key={`${cible.cible}:${cible.cibleId ?? ''}`}>
          {t('apercu.supplante', {
            cible: t(`cibles.${cible.cible.toLowerCase()}`),
            nom: cible.libelle ?? '—',
          })}
        </p>
      ))}
    </div>
  );
}
