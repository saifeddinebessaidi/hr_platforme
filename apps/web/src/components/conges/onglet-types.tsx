'use client';

import { MODES_DECOMPTE, type TypeCongeFiche } from '@hrp/shared';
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
import { cheminListe, enJours, useActions, useListe } from './commun';

/**
 * Onglet « Types de congés » de l'écran `CFG-LEA-001` (HRP-057).
 *
 * Les cinq indicateurs de comportement se cochent **indépendamment**
 * (`HRP-056`, CA-1) : c'est le fond du paramétrage, et les regrouper en
 * « profils » prédéfinis reviendrait à coder en dur les politiques qu'on
 * voulait précisément rendre configurables.
 *
 * Le **plafond de report ne s'affiche qu'avec le report** : un champ actif
 * sous une case décochée laisse saisir une valeur que le serveur refusera.
 */

interface Saisie {
  code: string;
  libelle: string;
  couleur: string;
  decompteLeSolde: boolean;
  justificatifRequis: boolean;
  visibleDesCollegues: boolean;
  reportable: boolean;
  plafondReportJours: string;
  modeDecompte: (typeof MODES_DECOMPTE)[number];
  preavisJours: string;
  derogationPreavisAutorisee: boolean;
  regularisationAutorisee: boolean;
}

const VIDE: Saisie = {
  code: '',
  libelle: '',
  couleur: '#2e7d32',
  decompteLeSolde: true,
  justificatifRequis: false,
  visibleDesCollegues: true,
  reportable: false,
  plafondReportJours: '',
  modeDecompte: 'OUVRE',
  preavisJours: '0',
  derogationPreavisAutorisee: false,
  regularisationAutorisee: false,
};

export function OngletTypes({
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
  const { chargement, items, erreur } = useListe<TypeCongeFiche>(
    cheminListe('conges/types', inclureArchives),
    version,
  );
  const actions = useActions(recharger, t, tErreurs);

  const [edition, setEdition] = React.useState<{
    type: TypeCongeFiche | null;
    saisie: Saisie;
  } | null>(null);

  async function enregistrer(): Promise<void> {
    if (!edition) return;
    const { type, saisie } = edition;

    const plafond = saisie.plafondReportJours.trim();
    const corps = {
      libelle: saisie.libelle,
      couleur: saisie.couleur,
      decompteLeSolde: saisie.decompteLeSolde,
      justificatifRequis: saisie.justificatifRequis,
      visibleDesCollegues: saisie.visibleDesCollegues,
      reportable: saisie.reportable,
      // `null` et non l'omission : décocher le report doit effacer le plafond,
      // et un champ omis laisserait la valeur d'avant, que le serveur refuse.
      plafondReportDemiJournees:
        saisie.reportable && plafond.length > 0 ? Math.round(Number(plafond) * 2) : null,
      modeDecompte: saisie.modeDecompte,
      preavisJours: Math.max(0, Math.round(Number(saisie.preavisJours.trim() || '0'))),
      derogationPreavisAutorisee: saisie.derogationPreavisAutorisee,
      regularisationAutorisee: saisie.regularisationAutorisee,
      ...(type ? {} : { code: saisie.code }),
    };

    const ok = await actions.agir(
      () =>
        apiFetch(type ? `/conges/types/${type.id}` : '/conges/types', {
          method: type ? 'PATCH' : 'POST',
          body: corps,
        }),
      type ? t('succes.modifie') : t('succes.cree'),
    );

    if (ok) setEdition(null);
  }

  const changerStatut = (type: TypeCongeFiche, statut: 'ACTIVE' | 'ARCHIVED') =>
    actions.agir(
      () => apiFetch(`/conges/types/${type.id}/statut`, { method: 'PATCH', body: { statut } }),
      statut === 'ARCHIVED' ? t('succes.archive') : t('succes.reactive'),
    );

  const supprimer = (type: TypeCongeFiche) =>
    actions.agir(
      () => apiFetch(`/conges/types/${type.id}`, { method: 'DELETE' }),
      t('succes.supprime'),
    );

  const colonnes: readonly DataTableColumn<TypeCongeFiche>[] = [
    { key: 'code', header: t('colonnes.code'), cell: (ligne) => ligne.code },
    {
      key: 'libelle',
      header: t('colonnes.libelle'),
      cell: (ligne) => (
        <span className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block size-3 rounded-full"
            style={{ backgroundColor: ligne.couleur }}
          />
          {ligne.libelle}
        </span>
      ),
    },
    {
      key: 'comportement',
      header: t('colonnes.comportement'),
      cell: (ligne) => {
        const dits = [
          ligne.decompteLeSolde ? t('indicateurs.decompte') : t('indicateurs.sansDecompte'),
          ...(ligne.justificatifRequis ? [t('indicateurs.justificatif')] : []),
          ...(ligne.visibleDesCollegues ? [] : [t('indicateurs.discret')]),
          ...(ligne.reportable
            ? [
                ligne.plafondReportDemiJournees === null
                  ? t('indicateurs.report')
                  : t('indicateurs.reportPlafonne', {
                      jours: enJours(ligne.plafondReportDemiJournees),
                    }),
              ]
            : []),
          t(`modesDecompte.${ligne.modeDecompte.toLowerCase()}`),
        ];
        return dits.join(' · ');
      },
    },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      cell: (ligne) => t(`statuts.${ligne.statut.toLowerCase()}`),
    },
  ];

  const majSaisie = (champ: Partial<Saisie>) =>
    setEdition((p) => (p ? { ...p, saisie: { ...p.saisie, ...champ } } : p));

  return (
    <div className="space-y-4">
      {peutConfigurer ? (
        <div className="flex justify-end">
          <Button type="button" onClick={() => setEdition({ type: null, saisie: VIDE })}>
            {t('types.ajouter')}
          </Button>
        </div>
      ) : null}

      <BandeauActions erreur={edition ? null : actions.erreur} succes={actions.succes} />

      <DataTable
        columns={colonnes}
        rows={items}
        rowKey={(ligne) => ligne.id}
        caption={t('types.legende')}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={recharger}
        emptyDescription={t('types.aucun')}
        {...(peutConfigurer
          ? {
              rowActions: (ligne: TypeCongeFiche) => (
                <BoutonsDeLigne
                  statut={ligne.statut}
                  enCours={actions.enCours}
                  nom={ligne.libelle}
                  onModifier={() =>
                    setEdition({
                      type: ligne,
                      saisie: {
                        code: ligne.code,
                        libelle: ligne.libelle,
                        couleur: ligne.couleur,
                        decompteLeSolde: ligne.decompteLeSolde,
                        justificatifRequis: ligne.justificatifRequis,
                        visibleDesCollegues: ligne.visibleDesCollegues,
                        reportable: ligne.reportable,
                        plafondReportJours:
                          ligne.plafondReportDemiJournees === null
                            ? ''
                            : enJours(ligne.plafondReportDemiJournees),
                        modeDecompte: ligne.modeDecompte,
                        preavisJours: String(ligne.preavisJours),
                        derogationPreavisAutorisee: ligne.derogationPreavisAutorisee,
                        regularisationAutorisee: ligne.regularisationAutorisee,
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
              {edition?.type ? t('types.titreEdition') : t('types.titreCreation')}
            </DialogTitle>
            <DialogDescription>{t('types.description')}</DialogDescription>
          </DialogHeader>

          <BandeauActions erreur={actions.erreur} succes={null} />

          <div className="space-y-3">
            {edition?.type ? null : (
              <FormField
                id="type-code"
                label={t('champs.code')}
                hint={t('champs.aideCode')}
                required
              >
                <Input
                  value={edition?.saisie.code ?? ''}
                  onChange={(evenement) => majSaisie({ code: evenement.target.value })}
                />
              </FormField>
            )}

            <FormField id="type-libelle" label={t('champs.libelle')} required>
              <Input
                value={edition?.saisie.libelle ?? ''}
                onChange={(evenement) => majSaisie({ libelle: evenement.target.value })}
              />
            </FormField>

            <FormField id="type-couleur" label={t('champs.couleur')}>
              <Input
                type="color"
                className="h-9 w-20 p-1"
                value={edition?.saisie.couleur ?? '#2e7d32'}
                onChange={(evenement) => majSaisie({ couleur: evenement.target.value })}
              />
            </FormField>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('types.legendeIndicateurs')}</legend>

              <Case
                id="type-decompte"
                label={t('champs.decompteLeSolde')}
                coche={edition?.saisie.decompteLeSolde ?? true}
                onChange={(coche) => majSaisie({ decompteLeSolde: coche })}
              />
              <Case
                id="type-justificatif"
                label={t('champs.justificatifRequis')}
                coche={edition?.saisie.justificatifRequis ?? false}
                onChange={(coche) => majSaisie({ justificatifRequis: coche })}
              />
              <Case
                id="type-visible"
                label={t('champs.visibleDesCollegues')}
                aide={t('champs.aideVisible')}
                coche={edition?.saisie.visibleDesCollegues ?? true}
                onChange={(coche) => majSaisie({ visibleDesCollegues: coche })}
              />
              <Case
                id="type-report"
                label={t('champs.reportable')}
                coche={edition?.saisie.reportable ?? false}
                onChange={(coche) =>
                  majSaisie(
                    coche ? { reportable: true } : { reportable: false, plafondReportJours: '' },
                  )
                }
              />
              {/*
                `HRP-061`, CA-6 — la régularisation est l'exception : une
                absence déclarée après coup échappe à tout arbitrage.
              */}
              <Case
                id="type-regularisation"
                label={t('champs.regularisationAutorisee')}
                aide={t('champs.aideRegularisation')}
                coche={edition?.saisie.regularisationAutorisee ?? false}
                onChange={(coche) => majSaisie({ regularisationAutorisee: coche })}
              />
            </fieldset>

            <FormField
              id="type-preavis"
              label={t('champs.preavisJours')}
              hint={t('champs.aidePreavis')}
            >
              <Input
                type="number"
                min={0}
                max={365}
                step={1}
                value={edition?.saisie.preavisJours ?? '0'}
                onChange={(evenement) =>
                  majSaisie(
                    // Décocher la dérogation en même temps : elle ne lève que
                    // ce qui existe, et le serveur la refuse sans préavis.
                    Number(evenement.target.value) > 0
                      ? { preavisJours: evenement.target.value }
                      : { preavisJours: evenement.target.value, derogationPreavisAutorisee: false },
                  )
                }
              />
            </FormField>

            {Number(edition?.saisie.preavisJours ?? '0') > 0 ? (
              <Case
                id="type-derogation"
                label={t('champs.derogationPreavisAutorisee')}
                aide={t('champs.aideDerogation')}
                coche={edition?.saisie.derogationPreavisAutorisee ?? false}
                onChange={(coche) => majSaisie({ derogationPreavisAutorisee: coche })}
              />
            ) : null}

            {edition?.saisie.reportable ? (
              <FormField
                id="type-plafond"
                label={t('champs.plafondReport')}
                hint={t('champs.aidePlafond')}
              >
                <Input
                  type="number"
                  min={0}
                  step={0.5}
                  value={edition.saisie.plafondReportJours}
                  onChange={(evenement) =>
                    majSaisie({ plafondReportJours: evenement.target.value })
                  }
                />
              </FormField>
            ) : null}

            <FormField
              id="type-mode"
              label={t('champs.modeDecompte')}
              hint={t('champs.aideModeDecompte')}
            >
              <select
                id="type-mode"
                className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                value={edition?.saisie.modeDecompte ?? 'OUVRE'}
                onChange={(evenement) =>
                  majSaisie({ modeDecompte: evenement.target.value as Saisie['modeDecompte'] })
                }
              >
                {MODES_DECOMPTE.map((mode) => (
                  <option key={mode} value={mode}>
                    {t(`modesDecompte.${mode.toLowerCase()}`)}
                  </option>
                ))}
              </select>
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
    </div>
  );
}

function Case({
  id,
  label,
  aide,
  coche,
  onChange,
}: {
  id: string;
  label: string;
  aide?: string;
  coche: boolean;
  onChange: (coche: boolean) => void;
}): React.JSX.Element {
  return (
    <div className="space-y-0.5">
      <label htmlFor={id} className="flex items-center gap-2 text-sm">
        <input
          id={id}
          type="checkbox"
          checked={coche}
          onChange={(evenement) => onChange(evenement.target.checked)}
        />
        {label}
      </label>
      {aide ? <p className="text-muted-foreground pl-6 text-xs">{aide}</p> : null}
    </div>
  );
}
