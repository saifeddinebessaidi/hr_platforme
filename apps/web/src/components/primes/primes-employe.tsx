'use client';

import {
  MOTIF_ANNULATION_VERSEMENT_MIN,
  PERMISSIONS,
  REFUS_VERSEMENT_PRIME,
  STATUTS_EXPORTABLES,
  type HistoriquePrimes,
  type MesPrimes,
  type PrimeHistorique,
  type StatutExportable,
  type VisibilitePrimes,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Select } from '@/components/ui/select';
import { ApiError, apiFetch, apiTelecharger } from '@/lib/api';
import { formatCurrency, formatDate, formatNumber } from '@/lib/format';

/** L'année en cours et les cinq précédentes : une prime ne s'exporte pas d'avance. */
const EXERCICES = Array.from({ length: 6 }, (_, recul) => String(new Date().getFullYear() - recul));

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

/**
 * Primes : historique, versement déclaré, export et visibilité (HRP-125,
 * `EXI-PRI-05`).
 *
 * **`CA-2` est un vocabulaire** : chaque statut a son libellé, et celui
 * d'une prime autorisée dit « autorisée ». Il n'existe aucun libellé
 * « payée » — la plateforme ne paie pas, et une prime n'est « versée » que
 * lorsque quelqu'un l'a déclaré.
 */

function argent(centimes: number | null, devise: string): string {
  return centimes === null ? '—' : formatCurrency(centimes / 100, devise);
}

function messageDeRefus(cause: unknown, t: Traduire): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  const detail = cause.details?.[0];
  switch (detail?.rule ?? cause.code) {
    case REFUS_VERSEMENT_PRIME.DATE_FUTURE:
      return t('refus.dateFuture');
    case REFUS_VERSEMENT_PRIME.DATE_AVANT_AUTORISATION:
      return t('refus.dateAvantAutorisation');
    case REFUS_VERSEMENT_PRIME.NON_AUTORISEE:
    case REFUS_VERSEMENT_PRIME.NON_VERSEE:
      return t('refus.statutChange');
    case REFUS_VERSEMENT_PRIME.PROPRE_DOSSIER:
      return t('refus.propreDossier');
    default:
      return t('refus.inattendu');
  }
}

// ---------------------------------------------------------------------------
// CA-5, CA-3, CA-8 — l'onglet « Primes » de la fiche
// ---------------------------------------------------------------------------

export function PrimesEmploye({ employeId }: { employeId: string }): React.JSX.Element {
  const t = useTranslations('primesEmploye');
  const peutVerser = usePermissions().has(PERMISSIONS.PRIMES_PRIME_VERSER);
  const [historique, setHistorique] = React.useState<HistoriquePrimes | null>(null);
  const [erreur, setErreur] = React.useState<'chargement' | 'propre' | null>(null);
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    let vivant = true;
    apiFetch<HistoriquePrimes>(`/employes/${employeId}/primes`)
      .then((recu) => {
        if (vivant) setHistorique(recu);
      })
      .catch((cause: unknown) => {
        if (!vivant) return;
        const propre =
          cause instanceof ApiError &&
          cause.details?.[0]?.rule === REFUS_VERSEMENT_PRIME.PROPRE_HISTORIQUE;
        setErreur(propre ? 'propre' : 'chargement');
      });
    return () => {
      vivant = false;
    };
  }, [employeId, version]);

  if (erreur === 'propre') return <p>{t('propreHistorique')}</p>;
  if (erreur) return <p role="alert">{t('erreurChargement')}</p>;
  if (historique === null) return <p role="status">{t('chargement')}</p>;
  if (historique.primes.length === 0) return <p>{t('vide')}</p>;

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground text-sm">{t('mention')}</p>
      <Table>
        <caption className="sr-only">{t('legende')}</caption>
        <TableHeader>
          <TableRow>
            <TableHead>{t('colonnes.exercice')}</TableHead>
            <TableHead>{t('colonnes.campagne')}</TableHead>
            <TableHead>{t('colonnes.departement')}</TableHead>
            <TableHead className="text-right">{t('colonnes.score')}</TableHead>
            <TableHead className="text-right">{t('colonnes.suggere')}</TableHead>
            <TableHead className="text-right">{t('colonnes.montant')}</TableHead>
            <TableHead>{t('colonnes.statut')}</TableHead>
            {peutVerser ? <TableHead>{t('colonnes.versement')}</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {historique.primes.map((prime) => (
            <TableRow key={prime.recommandationId}>
              <TableCell>{prime.exercice}</TableCell>
              <TableCell>{prime.campagneNom}</TableCell>
              <TableCell>{prime.departementNom}</TableCell>
              <TableCell className="text-right">
                {prime.scorePourCent === null
                  ? '—'
                  : `${formatNumber(prime.scorePourCent / 100, 1)} %`}
              </TableCell>
              <TableCell className="text-right">
                {argent(prime.montantSuggereCentimes, historique.devise)}
              </TableCell>
              <TableCell className="text-right">
                {argent(prime.montantCentimes, historique.devise)}
              </TableCell>
              <TableCell>
                <StatutPrime statut={prime.statut} verseeLe={prime.verseeLe} t={t} />
              </TableCell>
              {peutVerser ? (
                <TableCell>
                  <GesteVersement prime={prime} t={t} onFait={() => setVersion((v) => v + 1)} />
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function StatutPrime({
  statut,
  verseeLe,
  t,
}: {
  statut: PrimeHistorique['statut'];
  verseeLe: string | null;
  t: Traduire;
}): React.JSX.Element {
  return (
    <span>
      {t(`statuts.${statut.toLowerCase()}`)}
      {verseeLe ? (
        <span className="text-muted-foreground block text-xs">
          {t('verseeLe', { date: formatDate(verseeLe, 'UTC') })}
        </span>
      ) : null}
    </span>
  );
}

/**
 * `CA-3` — déclarer, date obligatoire ; `CA-8` — annuler, motif obligatoire.
 * Le geste n'est offert que là où le statut l'ouvre ; c'est le serveur qui
 * tranche, et son refus s'affiche sous le geste.
 */
function GesteVersement({
  prime,
  t,
  onFait,
}: {
  prime: PrimeHistorique;
  t: Traduire;
  onFait: () => void;
}): React.JSX.Element | null {
  const [valeur, setValeur] = React.useState('');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [envoi, setEnvoi] = React.useState(false);
  const id = `versement-${prime.recommandationId}`;

  if (prime.statut !== 'AUTORISEE' && prime.statut !== 'VERSEE') return null;
  const confirmer = prime.statut === 'AUTORISEE';

  const envoyer = async (): Promise<void> => {
    setRefus(null);
    if (!confirmer && valeur.trim().length < MOTIF_ANNULATION_VERSEMENT_MIN) {
      setRefus(t('refus.motif', { minimum: MOTIF_ANNULATION_VERSEMENT_MIN }));
      return;
    }
    if (confirmer && valeur === '') {
      setRefus(t('refus.dateRequise'));
      return;
    }
    setEnvoi(true);
    try {
      await apiFetch(
        confirmer
          ? `/primes/recommandations/${prime.recommandationId}/versement`
          : `/primes/recommandations/${prime.recommandationId}/versement/annuler`,
        {
          method: 'POST',
          body: confirmer ? { dateVersement: valeur } : { motif: valeur.trim() },
        },
      );
      setValeur('');
      onFait();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs font-medium">
        {confirmer ? t('versement.date') : t('versement.motif')}
      </label>
      <Input
        id={id}
        type={confirmer ? 'date' : 'text'}
        value={valeur}
        aria-invalid={refus ? true : undefined}
        aria-describedby={refus ? `${id}-refus` : undefined}
        onChange={(evenement) => setValeur(evenement.target.value)}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={envoi}
        onClick={() => void envoyer()}
      >
        {confirmer ? t('versement.confirmer') : t('versement.annuler')}
      </Button>
      {refus ? (
        <p id={`${id}-refus`} role="alert" className="text-destructive text-xs">
          {refus}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// CA-4 — mes primes
// ---------------------------------------------------------------------------

export function MesPrimesEcran(): React.JSX.Element {
  const t = useTranslations('primesEmploye');
  const [mes, setMes] = React.useState<MesPrimes | null>(null);
  const [erreur, setErreur] = React.useState(false);

  React.useEffect(() => {
    let vivant = true;
    apiFetch<MesPrimes>('/moi/primes')
      .then((recu) => {
        if (vivant) setMes(recu);
      })
      .catch(() => {
        if (vivant) setErreur(true);
      });
    return () => {
      vivant = false;
    };
  }, []);

  if (erreur) return <p role="alert">{t('erreurChargement')}</p>;
  if (mes === null) return <p role="status">{t('chargement')}</p>;
  // Une forme et non un filtre : fermée, la réponse n'a rien à afficher.
  if (!mes.visible) return <p>{t('nonPubliees')}</p>;
  if (mes.primes.length === 0) return <p>{t('mesVide')}</p>;

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground text-sm">{t('mentionEmploye')}</p>
      <Table>
        <caption className="sr-only">{t('mesLegende')}</caption>
        <TableHeader>
          <TableRow>
            <TableHead>{t('colonnes.exercice')}</TableHead>
            <TableHead>{t('colonnes.campagne')}</TableHead>
            <TableHead className="text-right">{t('colonnes.montant')}</TableHead>
            <TableHead>{t('colonnes.statut')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {mes.primes.map((prime) => (
            <TableRow key={prime.recommandationId}>
              <TableCell>{prime.exercice}</TableCell>
              <TableCell>{prime.campagneNom}</TableCell>
              <TableCell className="text-right">
                {argent(prime.montantCentimes, mes.devise)}
              </TableCell>
              <TableCell>
                <StatutPrime statut={prime.statut} verseeLe={prime.verseeLe} t={t} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CA-1, CA-7 — l'export vers la paie
// ---------------------------------------------------------------------------

/**
 * Le fichier de paie. Rendu seulement pour qui détient le droit d'exporter :
 * un bouton qui répondrait 403 se lit comme une panne — le serveur refuse de
 * toute façon (`HRP-031`, masquer n'est jamais protéger).
 */
export function ExportPrimes(): React.JSX.Element | null {
  const t = useTranslations('primesEmploye');
  const peutExporter = usePermissions().has(PERMISSIONS.PRIMES_PRIME_EXPORTER);
  const [exercice, setExercice] = React.useState('');
  const [statut, setStatut] = React.useState<StatutExportable | ''>('');
  const [refus, setRefus] = React.useState<string | null>(null);

  if (!peutExporter) return null;

  const exporter = async (): Promise<void> => {
    setRefus(null);
    const filtres = new URLSearchParams();
    if (/^\d{4}$/u.test(exercice)) filtres.set('exercice', exercice);
    if (statut !== '') filtres.set('statut', statut);
    try {
      await apiTelecharger(
        `/primes/export?${filtres.toString()}`,
        `primes-${exercice || 'tous'}.csv`,
      );
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  return (
    <section
      aria-labelledby="export-primes"
      className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
    >
      <h2 id="export-primes" className="text-lg font-semibold">
        {t('export.titre')}
      </h2>
      <p className="text-muted-foreground text-sm">{t('export.explication')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="export-exercice" className="text-sm font-medium">
            {t('export.exercice')}
          </label>
          <Select
            id="export-exercice"
            className="w-auto"
            value={exercice}
            onChange={(evenement) => setExercice(evenement.target.value)}
          >
            <option value="">{t('export.tousExercices')}</option>
            {EXERCICES.map((annee) => (
              <option key={annee} value={annee}>
                {annee}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <label htmlFor="export-statut" className="text-sm font-medium">
            {t('export.statut')}
          </label>
          <Select
            id="export-statut"
            className="w-auto"
            value={statut}
            onChange={(evenement) => setStatut(evenement.target.value as StatutExportable | '')}
          >
            <option value="">{t('export.tousStatuts')}</option>
            {STATUTS_EXPORTABLES.map((candidat) => (
              <option key={candidat} value={candidat}>
                {t(`statuts.${candidat.toLowerCase()}`)}
              </option>
            ))}
          </Select>
        </div>
        <Button type="button" onClick={() => void exporter()}>
          {t('export.bouton')}
        </Button>
      </div>
      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// CA-4 — la politique de visibilité
// ---------------------------------------------------------------------------

export function VisibilitePrimesReglage(): React.JSX.Element | null {
  const t = useTranslations('primesEmploye');
  const permissions = usePermissions();
  const peutLire = permissions.has(PERMISSIONS.PRIMES_POLITIQUE_CONSULTER);
  const peutRegler = permissions.has(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER);
  const [visibilite, setVisibilite] = React.useState<VisibilitePrimes | null>(null);
  const [refus, setRefus] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!peutLire) return;
    let vivant = true;
    apiFetch<VisibilitePrimes>('/primes/visibilite')
      .then((recu) => {
        if (vivant) setVisibilite(recu);
      })
      .catch(() => {
        if (vivant) setRefus(t('erreurChargement'));
      });
    return () => {
      vivant = false;
    };
  }, [peutLire, t]);

  if (!peutLire) return null;

  const basculer = async (visibleParEmploye: boolean): Promise<void> => {
    setRefus(null);
    try {
      setVisibilite(
        await apiFetch<VisibilitePrimes>('/primes/visibilite', {
          method: 'PUT',
          body: { visibleParEmploye },
        }),
      );
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  return (
    <section
      aria-labelledby="visibilite-primes"
      className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
    >
      <h2 id="visibilite-primes" className="text-lg font-semibold">
        {t('visibilite.titre')}
      </h2>
      <div className="flex items-center gap-2">
        <input
          id="visibilite-primes-case"
          type="checkbox"
          checked={visibilite?.visibleParEmploye ?? false}
          disabled={!peutRegler || visibilite === null}
          onChange={(evenement) => void basculer(evenement.target.checked)}
        />
        <label htmlFor="visibilite-primes-case" className="text-sm">
          {t('visibilite.libelle')}
        </label>
      </div>
      <p className="text-muted-foreground text-xs">
        {peutRegler ? t('visibilite.aide') : t('visibilite.lectureSeule')}
      </p>
      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}
    </section>
  );
}
