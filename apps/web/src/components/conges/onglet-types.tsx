'use client';

import {
  CRENEAUX_AUTORISATION,
  NATURES_CONGE,
  PALETTE_CONGES,
  PLAFOND_JOURNALIER_MAX_MINUTES,
  type NatureConge,
  type TypeCongeFiche,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { ChampCode } from '@/components/common/champ-code';
import { FormField } from '@/components/common/form-field';
import { SelecteurAjout } from '@/components/common/selecteur-ajout';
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
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { BadgeStatut } from '@/components/ui/badge';
import { cheminListe, dureesPossibles, enHeures, enJours, useActions, useListe } from './commun';

/**
 * Onglet « Types de congés » de l'écran `CFG-LEA-001` (HRP-057).
 *
 * On choisit d'abord un **libellé**, et sa nature décide des réglages montrés :
 * un congé s'acquiert, une maladie se plafonne en jours par an, une
 * autorisation se compte en heures. Un réglage sans objet ne s'affiche pas, et
 * ne part pas au serveur.
 */

/** Les libellés proposés, et ce que chacun est. */
const LIBELLES: readonly { libelle: string; nature: NatureConge }[] = [
  { libelle: 'Congé', nature: 'CONGE' },
  { libelle: 'Congé maladie', nature: 'MALADIE' },
  { libelle: 'Autorisation', nature: 'AUTORISATION' },
];

interface Saisie {
  libelle: string;
  /** `null` tant qu'aucun libellé n'est choisi : rien à régler encore. */
  nature: NatureConge | null;
  /** Libellé écrit à la main : sa nature reste à dire. */
  libre: boolean;
  couleur: string;
  acquisitionMode: 'MENSUEL' | 'FORFAIT_ANNUEL';
  acquisitionJours: string;
  decompteLeSolde: boolean;
  justificatifRequis: boolean;
  visibleDesCollegues: boolean;
  reportable: boolean;
  plafondReportJours: string;
  plafondAnnuelJours: string;
  plafondJournalierMinutes: number;
  creneauMinutes: number;
  preavisJours: string;
  derogationPreavisAutorisee: boolean;
  regularisationAutorisee: boolean;
}

const VIDE: Saisie = {
  libelle: '',
  nature: null,
  libre: false,
  couleur: PALETTE_CONGES[0],
  acquisitionMode: 'MENSUEL',
  acquisitionJours: '1',
  decompteLeSolde: true,
  justificatifRequis: false,
  visibleDesCollegues: true,
  reportable: false,
  plafondReportJours: '',
  plafondAnnuelJours: '',
  plafondJournalierMinutes: 120,
  creneauMinutes: 30,
  preavisJours: '0',
  derogationPreavisAutorisee: false,
  regularisationAutorisee: false,
};

/** Les réglages de départ d'une nature ; tous restent modifiables. */
const DEPART: Readonly<Record<NatureConge, Partial<Saisie>>> = {
  CONGE: { decompteLeSolde: true, justificatifRequis: false, regularisationAutorisee: false },
  // Une maladie se déclare souvent après coup, et avec un certificat.
  MALADIE: { decompteLeSolde: false, justificatifRequis: true, regularisationAutorisee: true },
  AUTORISATION: { decompteLeSolde: false, justificatifRequis: false },
  AUTRE: { decompteLeSolde: false },
};

const demiJourneesDe = (jours: string): number | null =>
  jours.trim() === '' ? null : Math.round(Number(jours) * 2);

function saisieDe(ligne: TypeCongeFiche): Saisie {
  return {
    ...VIDE,
    libelle: ligne.libelle,
    nature: ligne.nature,
    couleur: ligne.couleur,
    decompteLeSolde: ligne.decompteLeSolde,
    justificatifRequis: ligne.justificatifRequis,
    visibleDesCollegues: ligne.visibleDesCollegues,
    reportable: ligne.reportable,
    plafondReportJours: enSaisie(ligne.plafondReportDemiJournees),
    plafondAnnuelJours: enSaisie(ligne.plafondAnnuelDemiJournees),
    plafondJournalierMinutes: ligne.plafondJournalierMinutes ?? VIDE.plafondJournalierMinutes,
    creneauMinutes: ligne.creneauMinutes ?? VIDE.creneauMinutes,
    preavisJours: String(ligne.preavisJours),
    derogationPreavisAutorisee: ligne.derogationPreavisAutorisee,
    regularisationAutorisee: ligne.regularisationAutorisee,
  };
}

/** Une quantité pour un champ numérique, qui attend un point décimal. */
function enSaisie(demiJournees: number | null): string {
  return demiJournees === null ? '' : String(demiJournees / 2);
}

/** Le corps envoyé : seulement ce que la nature admet. */
function corpsDe(saisie: Saisie, nature: NatureConge, creation: boolean): Record<string, unknown> {
  const autorisation = nature === 'AUTORISATION';
  const decompte = nature === 'CONGE' || (nature === 'AUTRE' && saisie.decompteLeSolde);
  const reportable = decompte && saisie.reportable;
  const acquisition = demiJourneesDe(saisie.acquisitionJours);

  return {
    libelle: saisie.libelle,
    nature,
    couleur: saisie.couleur,
    decompteLeSolde: decompte,
    justificatifRequis: saisie.justificatifRequis,
    visibleDesCollegues: saisie.visibleDesCollegues,
    // `null` et non l'omission : retirer le report doit effacer son plafond.
    reportable,
    plafondReportDemiJournees: reportable ? demiJourneesDe(saisie.plafondReportJours) : null,
    plafondAnnuelDemiJournees:
      nature === 'MALADIE' || nature === 'AUTRE' ? demiJourneesDe(saisie.plafondAnnuelJours) : null,
    plafondJournalierMinutes: autorisation ? saisie.plafondJournalierMinutes : null,
    creneauMinutes: autorisation ? saisie.creneauMinutes : null,
    preavisJours: Math.max(0, Math.round(Number(saisie.preavisJours.trim() || '0'))),
    derogationPreavisAutorisee: saisie.derogationPreavisAutorisee,
    regularisationAutorisee: saisie.regularisationAutorisee,
    ...(creation && decompte && acquisition !== null && acquisition > 0
      ? { acquisition: { mode: saisie.acquisitionMode, valeurDemiJournees: acquisition } }
      : {}),
  };
}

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

    if (saisie.nature === null) return;
    const corps = corpsDe(saisie, saisie.nature, type === null);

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
            className="inline-block size-4 rounded-[3px]"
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
          ...(ligne.nature === 'AUTORISATION'
            ? [
                t('indicateurs.heures', {
                  plafond: enHeures(ligne.plafondJournalierMinutes ?? 0),
                  creneau: enHeures(ligne.creneauMinutes ?? 0),
                }),
              ]
            : [ligne.decompteLeSolde ? t('indicateurs.decompte') : t('indicateurs.sansDecompte')]),
          ...(ligne.plafondAnnuelDemiJournees === null
            ? []
            : [
                t('indicateurs.plafondAnnuel', { jours: enJours(ligne.plafondAnnuelDemiJournees) }),
              ]),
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
        ];
        return dits.join(' · ');
      },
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
                  onModifier={() => setEdition({ type: ligne, saisie: saisieDe(ligne) })}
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

          {edition ? (
            <Reglages
              type={edition.type}
              saisie={edition.saisie}
              existants={items}
              onChange={majSaisie}
            />
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEdition(null)}>
              {t('actions.annuler')}
            </Button>
            <Button
              type="button"
              disabled={actions.enCours || edition?.saisie.nature == null}
              onClick={() => void enregistrer()}
            >
              {t('actions.enregistrer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Les réglages d'un type : le libellé d'abord, puis ce que sa nature appelle. */
function Reglages({
  type,
  saisie,
  existants,
  onChange,
}: {
  type: TypeCongeFiche | null;
  saisie: Saisie;
  existants: readonly TypeCongeFiche[];
  onChange: (champ: Partial<Saisie>) => void;
}): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const { nature } = saisie;
  const autres = existants.filter((ligne) => ligne.id !== type?.id).map((ligne) => ligne.libelle);
  const decompte = nature === 'CONGE' || (nature === 'AUTRE' && saisie.decompteLeSolde);
  const preavis = Number(saisie.preavisJours || '0') > 0;

  const choisirLibelle = (libelle: string): void => {
    const propose = LIBELLES.find((ligne) => ligne.libelle === libelle);
    // En modification, la nature ne change pas : des demandes la suivent.
    if (type) onChange({ libelle });
    else if (propose) {
      onChange({ libelle, libre: false, nature: propose.nature, ...DEPART[propose.nature] });
    } else onChange({ libelle, libre: libelle !== '', nature: null });
  };

  return (
    <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="type-libelle" label={t('champs.libelle')} required>
          <SelecteurAjout
            value={saisie.libelle}
            options={LIBELLES.filter(({ libelle }) => !autres.includes(libelle)).map(
              ({ libelle }) => ({ value: libelle, label: libelle }),
            )}
            dejaPris={autres}
            onChange={choisirLibelle}
            onAjouter={choisirLibelle}
          />
        </FormField>
        <ChampCode id="type-code" chemin="/conges/types/prochain-code" valeur={type?.code} />
      </div>

      {saisie.libre ? (
        <FormField
          id="type-nature"
          label={t('champs.nature')}
          hint={t('champs.aideNature')}
          required
        >
          <Select
            value={nature ?? ''}
            onChange={(evenement) => {
              const choisie = NATURES_CONGE.find((valeur) => valeur === evenement.target.value);
              onChange(choisie ? { nature: choisie, ...DEPART[choisie] } : { nature: null });
            }}
          >
            <option value="">{t('champs.choisir')}</option>
            {NATURES_CONGE.map((valeur) => (
              <option key={valeur} value={valeur}>
                {t(`natures.${valeur.toLowerCase()}`)}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}

      <Palette valeur={saisie.couleur} onChange={(couleur) => onChange({ couleur })} />

      {nature === null ? (
        <p className="text-muted-foreground text-sm">{t('types.choisirLibelle')}</p>
      ) : (
        <>
          <Bloc titre={t(`types.reglages.${nature.toLowerCase()}`)}>
            {nature === 'AUTRE' ? (
              <Case
                id="type-decompte"
                label={t('champs.decompteLeSolde')}
                coche={saisie.decompteLeSolde}
                onChange={(coche) => onChange({ decompteLeSolde: coche })}
              />
            ) : null}

            {decompte && type === null ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="type-acquisition" label={t('champs.acquisition')}>
                  <Select
                    value={saisie.acquisitionMode}
                    onChange={(evenement) =>
                      onChange(
                        evenement.target.value === 'MENSUEL'
                          ? { acquisitionMode: 'MENSUEL', acquisitionJours: '1' }
                          : { acquisitionMode: 'FORFAIT_ANNUEL', acquisitionJours: '21' },
                      )
                    }
                  >
                    <option value="MENSUEL">{t('acquisitions.mensuel')}</option>
                    <option value="FORFAIT_ANNUEL">{t('acquisitions.annuel')}</option>
                  </Select>
                </FormField>
                <FormField
                  id="type-acquisition-jours"
                  label={t(
                    saisie.acquisitionMode === 'MENSUEL'
                      ? 'champs.joursParMois'
                      : 'champs.joursParAn',
                  )}
                  hint={
                    saisie.acquisitionMode === 'MENSUEL'
                      ? t('champs.soitParAn', {
                          jours: String(Number(saisie.acquisitionJours || '0') * 12).replace(
                            '.',
                            ',',
                          ),
                        })
                      : undefined
                  }
                  required
                >
                  <Input
                    type="number"
                    min={0.5}
                    step={0.5}
                    value={saisie.acquisitionJours}
                    onChange={(evenement) => onChange({ acquisitionJours: evenement.target.value })}
                  />
                </FormField>
              </div>
            ) : null}
            {decompte && type !== null ? (
              <p className="text-muted-foreground text-sm">{t('types.acquisitionAilleurs')}</p>
            ) : null}

            {nature === 'MALADIE' || nature === 'AUTRE' ? (
              <FormField
                id="type-plafond-annuel"
                label={t('champs.plafondAnnuel')}
                hint={t('champs.aidePlafondAnnuel')}
              >
                <Input
                  type="number"
                  min={0.5}
                  step={0.5}
                  value={saisie.plafondAnnuelJours}
                  onChange={(evenement) => onChange({ plafondAnnuelJours: evenement.target.value })}
                />
              </FormField>
            ) : null}

            {nature === 'AUTORISATION' ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField id="type-creneau" label={t('champs.creneau')} required>
                    <Select
                      value={saisie.creneauMinutes}
                      onChange={(evenement) => {
                        const creneau = Number(evenement.target.value);
                        onChange({
                          creneauMinutes: creneau,
                          // Le plafond reste un multiple du créneau.
                          plafondJournalierMinutes: Math.max(
                            creneau,
                            Math.trunc(saisie.plafondJournalierMinutes / creneau) * creneau,
                          ),
                        });
                      }}
                    >
                      {CRENEAUX_AUTORISATION.map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {enHeures(minutes)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <FormField id="type-plafond-heures" label={t('champs.plafondHeures')} required>
                    <Select
                      value={saisie.plafondJournalierMinutes}
                      onChange={(evenement) =>
                        onChange({ plafondJournalierMinutes: Number(evenement.target.value) })
                      }
                    >
                      {dureesPossibles(saisie.creneauMinutes, PLAFOND_JOURNALIER_MAX_MINUTES).map(
                        (minutes) => (
                          <option key={minutes} value={minutes}>
                            {enHeures(minutes)}
                          </option>
                        ),
                      )}
                    </Select>
                  </FormField>
                </div>
                {/* Ce que l'employé verra : la règle se comprend sur ses choix. */}
                <div className="space-y-1.5">
                  <p className="text-xs font-medium">{t('types.dureesProposees')}</p>
                  <ul className="flex flex-wrap gap-1.5">
                    {dureesPossibles(saisie.creneauMinutes, saisie.plafondJournalierMinutes).map(
                      (minutes) => (
                        <li key={minutes} className="bg-muted rounded-md px-2 py-1 text-xs">
                          {enHeures(minutes)}
                        </li>
                      ),
                    )}
                  </ul>
                  <p className="text-muted-foreground text-xs">{t('types.titreEtMotif')}</p>
                </div>
              </>
            ) : null}

            {decompte ? (
              <>
                <Case
                  id="type-report"
                  label={t('champs.reportable')}
                  coche={saisie.reportable}
                  onChange={(coche) =>
                    onChange(
                      coche ? { reportable: true } : { reportable: false, plafondReportJours: '' },
                    )
                  }
                />
                {saisie.reportable ? (
                  <FormField
                    id="type-plafond"
                    label={t('champs.plafondReport')}
                    hint={t('champs.aidePlafond')}
                  >
                    <Input
                      type="number"
                      min={0}
                      step={0.5}
                      value={saisie.plafondReportJours}
                      onChange={(evenement) =>
                        onChange({ plafondReportJours: evenement.target.value })
                      }
                    />
                  </FormField>
                ) : null}
              </>
            ) : null}
          </Bloc>

          <Bloc titre={t('types.reglesDemande')}>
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
                value={saisie.preavisJours}
                onChange={(evenement) =>
                  onChange(
                    // Une dérogation ne lève que ce qui existe : sans préavis,
                    // le serveur la refuse.
                    Number(evenement.target.value) > 0
                      ? { preavisJours: evenement.target.value }
                      : { preavisJours: evenement.target.value, derogationPreavisAutorisee: false },
                  )
                }
              />
            </FormField>
            {preavis ? (
              <Case
                id="type-derogation"
                label={t('champs.derogationPreavisAutorisee')}
                aide={t('champs.aideDerogation')}
                coche={saisie.derogationPreavisAutorisee}
                onChange={(coche) => onChange({ derogationPreavisAutorisee: coche })}
              />
            ) : null}
            <Case
              id="type-justificatif"
              label={t('champs.justificatifRequis')}
              coche={saisie.justificatifRequis}
              onChange={(coche) => onChange({ justificatifRequis: coche })}
            />
            <Case
              id="type-visible"
              label={t('champs.visibleDesCollegues')}
              aide={t('champs.aideVisible')}
              coche={saisie.visibleDesCollegues}
              onChange={(coche) => onChange({ visibleDesCollegues: coche })}
            />
            <Case
              id="type-regularisation"
              label={t('champs.regularisationAutorisee')}
              coche={saisie.regularisationAutorisee}
              onChange={(coche) => onChange({ regularisationAutorisee: coche })}
            />
          </Bloc>
        </>
      )}
    </div>
  );
}

function Bloc({
  titre,
  children,
}: {
  titre: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <fieldset className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4">
      <legend className="px-1 text-sm font-semibold">{titre}</legend>
      {children}
    </fieldset>
  );
}

/** Des couleurs prédéfinies, en carrés. Une ancienne couleur libre reste offerte. */
function Palette({
  valeur,
  onChange,
}: {
  valeur: string;
  onChange: (couleur: string) => void;
}): React.JSX.Element {
  const t = useTranslations('conges.parametres');
  const couleurs: readonly string[] = PALETTE_CONGES;
  const offertes = couleurs.includes(valeur) ? couleurs : [valeur, ...couleurs];

  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">{t('champs.couleur')}</legend>
      <div className="flex flex-wrap gap-2">
        {offertes.map((couleur, rang) => (
          <label
            key={couleur}
            className={cn(
              'has-focus-visible:ring-ring block size-8 cursor-pointer rounded-[3px] ring-offset-2 has-focus-visible:ring-2',
              couleur === valeur && 'ring-foreground ring-2',
            )}
            style={{ backgroundColor: couleur }}
          >
            <input
              type="radio"
              name="type-couleur"
              className="sr-only"
              aria-label={t('champs.couleurNumero', { numero: rang + 1 })}
              checked={couleur === valeur}
              onChange={() => onChange(couleur)}
            />
          </label>
        ))}
      </div>
    </fieldset>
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
