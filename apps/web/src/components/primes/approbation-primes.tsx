'use client';

import {
  MOTIF_RENVOI_PRIME_MIN,
  REFUS_BUDGET_PRIME,
  REFUS_CIRCUIT_PRIME,
  type ComparaisonManagerPrime,
  type DecisionLotPrime,
  type FilePrimes,
  type LignePrimeEnCircuit,
  type LotPrime,
  type MotifEcartementPrime,
  type PortePrime,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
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
import { ApiError, apiFetch } from '@/lib/api';
import { formatCurrency, formatNumber } from '@/lib/format';

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

/** Le chemin de la file et le verbe de la décision, par porte. */
const ROUTES_PAR_PORTE: Readonly<Record<PortePrime, { file: string; geste: string }>> = {
  VALIDATION_RH: { file: 'validation', geste: 'valider' },
  APPROBATION_FINANCE: { file: 'approbation', geste: 'approuver' },
};

function cleDuLot(lot: Pick<LotPrime, 'campagneId' | 'departementId' | 'etape'>): string {
  return `${lot.campagneId}|${lot.departementId}|${String(lot.etape)}`;
}

function pourcent(centiemes: number | null, signe = false): string {
  if (centiemes === null) return '—';
  const prefixe = signe && centiemes > 0 ? '+' : '';
  return `${prefixe}${formatNumber(centiemes / 100, 1)} %`;
}

/**
 * Écran `REW-APP-001` — validation RH et approbation Finance des primes
 * (HRP-124, `EXI-PRI-04`).
 *
 * **L'écran ne calcule rien** (`HRP-096`, `HRP-108`) : total, enveloppe,
 * écart, anomalies et comparaison viennent du serveur, qui les tire des
 * fonctions de `HRP-119`, `HRP-121` et `HRP-123`. Un « dans l'enveloppe »
 * recomposé au navigateur aurait été la seconde vérité, celle qu'on lit au
 * moment d'approuver — et que `controlerDans` démentirait.
 *
 * **La porte est fixée par la route** et non choisie à l'écran : chacune
 * lit sa file par sa permission (`CA-8`), et un sélecteur aurait proposé à
 * la Finance une file que le serveur lui refuse.
 *
 * **Les lignes qu'on ne peut pas traiter n'y figurent pas** (`CA-5`,
 * `HRP-123`) : le lot dit combien et pourquoi, sans les nommer.
 */
export function ApprobationPrimes({ porte }: { porte: PortePrime }): React.JSX.Element {
  const t = useTranslations('circuitPrime');
  const [file, setFile] = React.useState<FilePrimes | null>(null);
  const [erreur, setErreur] = React.useState(false);
  const [version, setVersion] = React.useState(0);
  const [ouvert, setOuvert] = React.useState<string | null>(null);
  const [annonce, setAnnonce] = React.useState<string | null>(null);

  React.useEffect(() => {
    let vivant = true;
    apiFetch<FilePrimes>(`/primes/circuit/file/${ROUTES_PAR_PORTE[porte].file}`)
      .then((recue) => {
        if (vivant) {
          setFile(recue);
          setErreur(false);
        }
      })
      .catch(() => {
        if (vivant) setErreur(true);
      });
    return () => {
      vivant = false;
    };
  }, [porte, version]);

  if (erreur) return <p role="alert">{t('erreurChargement')}</p>;
  if (file === null) return <p role="status">{t('chargement')}</p>;

  const lotOuvert = file.lots.find((lot) => cleDuLot(lot) === ouvert) ?? null;

  return (
    <div className="space-y-8">
      {/* `CA-1` de `HRP-120` — ce sont des recommandations, jamais un paiement. */}
      <p className="text-muted-foreground text-sm">{t('mention')}</p>

      <p aria-live="polite" className="text-sm font-medium">
        {annonce}
      </p>

      <Synthese
        lots={file.lots}
        ouvert={ouvert}
        onOuvrir={(cle) => {
          setOuvert(cle);
          setAnnonce(null);
        }}
        t={t}
      />

      {lotOuvert ? (
        <DetailLot
          key={cleDuLot(lotOuvert)}
          lot={lotOuvert}
          porte={porte}
          t={t}
          onDecide={(message) => {
            setAnnonce(message);
            setOuvert(null);
            setVersion((v) => v + 1);
          }}
        />
      ) : null}

      <Comparaison comparaison={file.comparaison} devise={file.lots[0]?.devise ?? 'EUR'} t={t} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// CA-1 — la synthèse par département
// ---------------------------------------------------------------------------

function Synthese({
  lots,
  ouvert,
  onOuvrir,
  t,
}: {
  lots: readonly LotPrime[];
  ouvert: string | null;
  onOuvrir: (cle: string) => void;
  t: Traduire;
}): React.JSX.Element {
  if (lots.length === 0) return <p>{t('fileVide')}</p>;

  return (
    <section aria-labelledby="synthese-primes" className="space-y-2">
      <h2 id="synthese-primes" className="text-lg font-semibold">
        {t('synthese.titre')}
      </h2>
      <Table>
        <caption className="sr-only">{t('synthese.legende')}</caption>
        <TableHeader>
          <TableRow>
            <TableHead>{t('synthese.campagne')}</TableHead>
            <TableHead>{t('synthese.departement')}</TableHead>
            <TableHead className="text-right">{t('synthese.etape')}</TableHead>
            <TableHead className="text-right">{t('synthese.lignes')}</TableHead>
            <TableHead className="text-right">{t('synthese.total')}</TableHead>
            <TableHead className="text-right">{t('synthese.disponible')}</TableHead>
            <TableHead className="text-right">{t('synthese.ecart')}</TableHead>
            <TableHead className="text-right">{t('synthese.anomalies')}</TableHead>
            <TableHead>{t('synthese.action')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lots.map((lot) => {
            const cle = cleDuLot(lot);
            const argent = (centimes: number): string => formatCurrency(centimes / 100, lot.devise);
            const ecartees = totalEcartees(lot.ecartees);
            return (
              <TableRow key={cle}>
                <TableCell>{lot.campagneNom}</TableCell>
                <TableCell>{lot.departementNom}</TableCell>
                <TableCell className="text-right">{lot.etape}</TableCell>
                <TableCell className="text-right">
                  {lot.lignes.length}
                  {ecartees > 0 ? (
                    <div className="text-muted-foreground text-xs">
                      {t('synthese.ecartees', { nombre: ecartees })}
                    </div>
                  ) : null}
                </TableCell>
                <TableCell className="text-right">{argent(lot.totalCentimes)}</TableCell>
                <TableCell className="text-right">
                  {lot.budget ? argent(lot.budget.disponibleCentimes) : t('synthese.sansBudget')}
                </TableCell>
                <TableCell className="text-right">
                  {lot.budget ? (
                    <>
                      {argent(lot.budget.ecartCentimes)}
                      {lot.budget.depassement ? (
                        // Un **mot**, jamais une seule couleur (`HRP-054`).
                        <div className="text-destructive text-xs font-medium">
                          {t('synthese.depassement')}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell className="text-right">{lot.lignesEnAnomalie}</TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-pressed={ouvert === cle}
                    aria-label={t('synthese.examinerLot', {
                      campagne: lot.campagneNom,
                      departement: lot.departementNom,
                    })}
                    onClick={() => onOuvrir(cle)}
                  >
                    {t('synthese.examiner')}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function totalEcartees(ecartees: Readonly<Record<MotifEcartementPrime, number>>): number {
  return Object.values(ecartees).reduce((somme, nombre) => somme + nombre, 0);
}

// ---------------------------------------------------------------------------
// CA-2, CA-3, CA-4 — le détail d'un lot et la décision
// ---------------------------------------------------------------------------

function DetailLot({
  lot,
  porte,
  t,
  onDecide,
}: {
  lot: LotPrime;
  porte: PortePrime;
  t: Traduire;
  onDecide: (annonce: string) => void;
}): React.JSX.Element {
  const [rejets, setRejets] = React.useState<Record<string, string>>({});
  const [motifRenvoi, setMotifRenvoi] = React.useState('');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [envoi, setEnvoi] = React.useState(false);

  const argent = (centimes: number | null): string =>
    centimes === null ? '—' : formatCurrency(centimes / 100, lot.devise);
  const idTitre = `lot-${lot.campagneId}-${lot.departementId}`;
  const ecartees = totalEcartees(lot.ecartees);

  const decider = async (decision: 'ACCORDEE' | 'RENVOYEE'): Promise<void> => {
    setRefus(null);
    // Le motif d'un rejet est exigé au serveur ; on ne l'envoie pas vide
    // pour autant — le refus dirait « motif requis » d'une ligne qu'on a
    // simplement oublié de remplir.
    const manquants = Object.entries(rejets).filter(
      ([, motif]) => motif.trim().length < MOTIF_RENVOI_PRIME_MIN,
    );
    if (decision === 'ACCORDEE' && manquants.length > 0) {
      setRefus(t('refus.motifRejet', { minimum: MOTIF_RENVOI_PRIME_MIN }));
      return;
    }
    if (decision === 'RENVOYEE' && motifRenvoi.trim().length < MOTIF_RENVOI_PRIME_MIN) {
      setRefus(t('refus.motifRenvoi', { minimum: MOTIF_RENVOI_PRIME_MIN }));
      return;
    }

    setEnvoi(true);
    try {
      const resultat = await apiFetch<DecisionLotPrime>(
        `/primes/circuit/lots/${lot.campagneId}/${lot.departementId}/${ROUTES_PAR_PORTE[porte].geste}`,
        {
          method: 'POST',
          body:
            decision === 'ACCORDEE'
              ? {
                  etape: lot.etape,
                  decision,
                  rejets: Object.entries(rejets).map(([recommandationId, motif]) => ({
                    recommandationId,
                    motif: motif.trim(),
                  })),
                }
              : { etape: lot.etape, decision, motif: motifRenvoi.trim() },
        },
      );
      onDecide(
        t('resultat', {
          accordees: resultat.accordees,
          autorisees: resultat.autorisees,
          renvoyees: resultat.renvoyees,
          ecartees: resultat.ecartees.length,
        }),
      );
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, lot.devise, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <section
      aria-labelledby={idTitre}
      className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4"
    >
      <h2 id={idTitre} className="text-lg font-semibold">
        {t('detail.titre', { campagne: lot.campagneNom, departement: lot.departementNom })}
      </h2>

      {lot.budget?.depassement ? (
        // `CA-4` — annoncé avant le geste ; c'est le serveur qui bloque.
        <p className="text-destructive text-sm font-medium">
          {porte === 'APPROBATION_FINANCE'
            ? t('detail.depassementFinance', { montant: argent(-lot.budget.ecartCentimes) })
            : t('detail.depassementRh', { montant: argent(-lot.budget.ecartCentimes) })}
        </p>
      ) : null}
      {lot.budget === null ? <p className="text-sm">{t('detail.sansBudget')}</p> : null}
      {ecartees > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('detail.ecartees', {
            propre: lot.ecartees.PROPRE_DOSSIER,
            cumul: lot.ecartees.CUMUL_ETAPES,
          })}
        </p>
      ) : null}

      {lot.lignes.length === 0 ? (
        <p>{t('detail.rienATraiter')}</p>
      ) : (
        <Table>
          <caption className="sr-only">
            {t('detail.legende', { departement: lot.departementNom })}
          </caption>
          <TableHeader>
            <TableRow>
              <TableHead>{t('colonnes.employe')}</TableHead>
              <TableHead>{t('colonnes.manager')}</TableHead>
              <TableHead className="text-right">{t('colonnes.score')}</TableHead>
              <TableHead className="text-right">{t('colonnes.suggere')}</TableHead>
              <TableHead className="text-right">{t('colonnes.recommande')}</TableHead>
              <TableHead className="text-right">{t('colonnes.ecart')}</TableHead>
              <TableHead>{t('colonnes.justification')}</TableHead>
              <TableHead>{t('colonnes.anomalies')}</TableHead>
              <TableHead>{t('colonnes.rejet')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lot.lignes.map((ligne) => (
              <LigneDetail
                key={ligne.recommandationId}
                ligne={ligne}
                argent={argent}
                motifRejet={rejets[ligne.recommandationId]}
                onRejet={(motif) =>
                  setRejets(({ [ligne.recommandationId]: _retire, ...reste }) =>
                    motif === null ? reste : { ...reste, [ligne.recommandationId]: motif },
                  )
                }
                t={t}
              />
            ))}
          </TableBody>
        </Table>
      )}

      <div className="max-w-xl space-y-1">
        <label htmlFor={`${idTitre}-motif`} className="text-sm font-medium">
          {t('detail.motifRenvoi')}
        </label>
        <Input
          id={`${idTitre}-motif`}
          value={motifRenvoi}
          onChange={(evenement) => setMotifRenvoi(evenement.target.value)}
        />
        <p className="text-muted-foreground text-xs">
          {porte === 'APPROBATION_FINANCE'
            ? t('detail.aideRenvoiFinance')
            : t('detail.aideRenvoiRh')}
        </p>
      </div>

      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={envoi || lot.lignes.length === 0}
          onClick={() => void decider('ACCORDEE')}
        >
          {porte === 'APPROBATION_FINANCE' ? t('actions.approuver') : t('actions.valider')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={envoi || lot.lignes.length === 0}
          onClick={() => void decider('RENVOYEE')}
        >
          {t('actions.renvoyer')}
        </Button>
      </div>
    </section>
  );
}

function LigneDetail({
  ligne,
  argent,
  motifRejet,
  onRejet,
  t,
}: {
  ligne: LignePrimeEnCircuit;
  argent: (centimes: number | null) => string;
  motifRejet: string | undefined;
  onRejet: (motif: string | null) => void;
  t: Traduire;
}): React.JSX.Element {
  const idCase = `rejet-${ligne.recommandationId}`;
  const rejetee = motifRejet !== undefined;

  return (
    <TableRow>
      <TableCell>{ligne.employeNom}</TableCell>
      <TableCell>{ligne.recommandeurNom}</TableCell>
      <TableCell className="text-right">{pourcent(ligne.scorePourCent)}</TableCell>
      <TableCell className="text-right">{argent(ligne.montantSuggereCentimes)}</TableCell>
      <TableCell className="text-right">{argent(ligne.montantCentimes)}</TableCell>
      <TableCell className="text-right">{pourcent(ligne.ecartPourCent, true)}</TableCell>
      <TableCell className="max-w-xs text-sm">{ligne.justification ?? '—'}</TableCell>
      <TableCell>
        {ligne.anomalies.length === 0 ? (
          '—'
        ) : (
          <ul className="text-xs font-medium">
            {ligne.anomalies.map((anomalie) => (
              <li key={anomalie}>{t(`anomalies.${anomalie.toLowerCase()}`)}</li>
            ))}
          </ul>
        )}
      </TableCell>
      <TableCell className="space-y-1">
        <div className="flex items-center gap-2">
          <input
            id={idCase}
            type="checkbox"
            checked={rejetee}
            onChange={(evenement) => onRejet(evenement.target.checked ? '' : null)}
          />
          <label htmlFor={idCase} className="text-sm">
            {t('detail.rejeter')}
          </label>
        </div>
        {rejetee ? (
          <Input
            aria-label={t('detail.motifRejetPour', { employe: ligne.employeNom })}
            value={motifRejet}
            onChange={(evenement) => onRejet(evenement.target.value)}
          />
        ) : null}
      </TableCell>
    </TableRow>
  );
}

// ---------------------------------------------------------------------------
// CA-6 — la comparaison des managers
// ---------------------------------------------------------------------------

function Comparaison({
  comparaison,
  devise,
  t,
}: {
  comparaison: readonly ComparaisonManagerPrime[];
  devise: string;
  t: Traduire;
}): React.JSX.Element | null {
  if (comparaison.length === 0) return null;
  const argent = (centimes: number | null): string =>
    centimes === null ? '—' : formatCurrency(centimes / 100, devise);

  return (
    <section aria-labelledby="comparaison-managers" className="space-y-2">
      <h2 id="comparaison-managers" className="text-lg font-semibold">
        {t('comparaison.titre')}
      </h2>
      <p className="text-muted-foreground text-sm">{t('comparaison.explication')}</p>
      <Table>
        <caption className="sr-only">{t('comparaison.titre')}</caption>
        <TableHeader>
          <TableRow>
            <TableHead>{t('comparaison.manager')}</TableHead>
            <TableHead className="text-right">{t('comparaison.lignes')}</TableHead>
            <TableHead className="text-right">{t('comparaison.moyenneRecommandee')}</TableHead>
            <TableHead className="text-right">{t('comparaison.moyenneSuggeree')}</TableHead>
            <TableHead className="text-right">{t('comparaison.rapport')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {comparaison.map((ligne) => (
            <TableRow key={ligne.recommandeurId}>
              <TableCell>{ligne.recommandeurNom}</TableCell>
              <TableCell className="text-right">
                {t('comparaison.lignesComparables', {
                  comparables: ligne.lignesComparables,
                  total: ligne.lignes,
                })}
              </TableCell>
              <TableCell className="text-right">
                {argent(ligne.moyenneRecommandeeCentimes)}
              </TableCell>
              <TableCell className="text-right">{argent(ligne.moyenneSuggereeCentimes)}</TableCell>
              <TableCell className="text-right">{pourcent(ligne.rapportPourCent)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Refus — traduits par leur code, jamais par le message technique (ADR 0002)
// ---------------------------------------------------------------------------

function messageDeRefus(cause: unknown, devise: string, t: Traduire): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  const detail = cause.details?.[0];
  switch (detail?.rule ?? cause.code) {
    case REFUS_BUDGET_PRIME.BUDGET_DEPASSE: {
      const depassement = Number(detail?.params?.['depassementCentimes'] ?? 0);
      return t('refus.budgetDepasse', { montant: formatCurrency(depassement / 100, devise) });
    }
    case REFUS_BUDGET_PRIME.BUDGET_ABSENT:
      return t('refus.budgetAbsent');
    case REFUS_CIRCUIT_PRIME.LOT_MODIFIE:
      return t('refus.lotModifie');
    case REFUS_CIRCUIT_PRIME.MAUVAISE_PORTE:
      return t('refus.mauvaisePorte');
    case REFUS_CIRCUIT_PRIME.PAS_SON_ETAPE:
      return t('refus.pasSonEtape');
    case REFUS_CIRCUIT_PRIME.PROPRE_DOSSIER:
      return t('refus.propreDossier');
    case REFUS_CIRCUIT_PRIME.CUMUL_ETAPES:
      return t('refus.cumulEtapes');
    case REFUS_CIRCUIT_PRIME.MOTIF_REQUIS:
      return t('refus.motifRenvoi', { minimum: MOTIF_RENVOI_PRIME_MIN });
    case REFUS_CIRCUIT_PRIME.LIGNE_HORS_LOT:
      return t('refus.lotModifie');
    default:
      return cause.status === 404 ? t('refus.lotModifie') : t('refus.inattendu');
  }
}
