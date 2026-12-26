'use client';

import {
  JUSTIFICATION_CALIBRATION_MIN,
  type AjustementCalibrationInput,
  type CopieCalibree,
  type GroupeDistribution,
  type SessionCalibrationDetail,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { useRessource, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { racineCalibration, type PorteCalibration } from './calibration';
import {
  centiemesDepuisSaisie,
  ecartLisible,
  messagesDeRefus,
  scoreLisible,
} from './calibration-commun';

/**
 * Une session de calibration — `HRP-135`, `CA-3`, `CA-4`, `CA-7`, `CA-9`.
 *
 * **L'écran ne calcule rien** : la distribution vient du serveur
 * (`distributionCalibration`), et les gestes offerts viennent de `actions`
 * — vu d'un participant, il n'y en a aucun (`CA-9`). La distribution
 * **situe sans juger** : aucun score n'est proposé, aucune courbe imposée.
 */
export function SessionCalibrationEcran({
  sessionId,
  porte,
}: {
  sessionId: string;
  porte: PorteCalibration;
}): React.JSX.Element {
  const t = useTranslations('calibration');
  const racine = racineCalibration(porte);
  const [version, setVersion] = React.useState(0);
  const lu = useRessource<SessionCalibrationDetail>(`${racine.api}/${sessionId}`, version);
  const recharger = (): void => setVersion((v) => v + 1);

  if (lu.erreur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('chargementEchoue')}
      </p>
    );
  }
  if (lu.chargement || lu.valeur === undefined) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t('chargement')}
      </p>
    );
  }
  const session = lu.valeur;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Link href={racine.ecran} className="text-sm underline">
          {t('detail.retour')}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{session.nom}</h1>
        <p className="text-muted-foreground text-sm">
          {t('detail.contexte', {
            campagne: session.campagne.nom,
            statut: t(`statut.${session.statut.toLowerCase()}`),
            echelle: `${String(session.echelle.min)}–${String(session.echelle.max)}`,
          })}
        </p>
        {session.statut === 'CLOSE' ? <p className="text-sm">{t('detail.lectureSeule')}</p> : null}
        <p className="text-muted-foreground text-sm">
          {t('detail.participants', {
            noms: session.participants.map((p) => p.nom).join(', ') || '—',
          })}
        </p>
      </div>

      <section aria-labelledby="distribution" className="space-y-3">
        <h2 id="distribution" className="text-base font-semibold">
          {t('distribution.titre')}
        </h2>
        <p className="text-sm">
          {t('distribution.moyenne', {
            moyenne: scoreLisible(session.distribution.moyenneCentiemes),
            effectif: session.distribution.effectif,
          })}
        </p>
        <p className="text-muted-foreground text-xs">{t('distribution.situe')}</p>
        <TableDistribution
          titre={t('distribution.parManager')}
          groupes={session.distribution.parEvaluateur}
          t={t}
        />
        <TableDistribution
          titre={t('distribution.parDepartement')}
          groupes={session.distribution.parDepartement}
          t={t}
        />
      </section>

      <section aria-labelledby="copies" className="space-y-2">
        <h2 id="copies" className="text-base font-semibold">
          {t('copies.titre')}
        </h2>
        <ul className="border-border-soft bg-card shadow-card divide-border divide-y rounded-xl border">
          {session.copies.map((copie) => (
            <LigneCopie
              key={copie.evaluationId}
              copie={copie}
              sessionId={session.id}
              ajustable={session.actions.ajuster}
              t={t}
              ajustee={recharger}
            />
          ))}
        </ul>
      </section>

      <section aria-labelledby="ajustements" className="space-y-2">
        <h2 id="ajustements" className="text-base font-semibold">
          {t('ajustements.titre')}
        </h2>
        {session.ajustementsDetail.length === 0 ? (
          <p className="text-sm">{t('ajustements.aucun')}</p>
        ) : (
          <ul className="space-y-2">
            {session.ajustementsDetail.map((a) => (
              <li key={a.id} className="rounded-md border p-2 text-sm">
                <p>
                  {t('ajustements.ligne', {
                    evalue: a.evalue,
                    avant: scoreLisible(a.scoreAvantCentiemes),
                    apres: scoreLisible(a.scoreApresCentiemes),
                    acteur: a.acteur ?? '—',
                    le: formatDateTime(a.le),
                  })}
                </p>
                <p className="text-muted-foreground whitespace-pre-wrap">{a.justification}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {session.actions.cloturer ? <Cloture sessionId={session.id} t={t} close={recharger} /> : null}
    </div>
  );
}

function TableDistribution({
  titre,
  groupes,
  t,
}: {
  titre: string;
  groupes: readonly GroupeDistribution[];
  t: Traduire;
}): React.JSX.Element {
  return (
    <table className="w-full text-sm">
      <caption className="text-left font-medium">{titre}</caption>
      <thead>
        <tr className="text-left">
          <th scope="col">{t('distribution.groupe')}</th>
          <th scope="col">{t('distribution.effectif')}</th>
          <th scope="col">{t('distribution.moyenneCol')}</th>
          <th scope="col">{t('distribution.plage')}</th>
          <th scope="col">{t('distribution.ecart')}</th>
        </tr>
      </thead>
      <tbody>
        {groupes.map((groupe) => (
          <tr key={groupe.cle ?? '∅'} className="border-t">
            <th scope="row" className="py-1 text-left font-normal">
              {groupe.libelle}
            </th>
            <td>{groupe.effectif}</td>
            <td>{scoreLisible(groupe.moyenneCentiemes)}</td>
            <td>
              {t('distribution.plageValeur', {
                min: scoreLisible(groupe.minCentiemes),
                max: scoreLisible(groupe.maxCentiemes),
              })}
            </td>
            <td>{ecartLisible(groupe.ecartCentiemes)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LigneCopie({
  copie,
  sessionId,
  ajustable,
  t,
  ajustee,
}: {
  copie: CopieCalibree;
  sessionId: string;
  ajustable: boolean;
  t: Traduire;
  ajustee: () => void;
}): React.JSX.Element {
  const [ouvert, setOuvert] = React.useState(false);
  const [score, setScore] = React.useState('');
  const [justification, setJustification] = React.useState('');
  const [erreurs, setErreurs] = React.useState<string[]>([]);
  const [envoi, setEnvoi] = React.useState(false);
  const centiemes = centiemesDepuisSaisie(score);
  const idScore = `score-${copie.evaluationId}`;
  const idJustif = `justif-${copie.evaluationId}`;

  const ajuster = async (): Promise<void> => {
    if (centiemes === null) return;
    setEnvoi(true);
    setErreurs([]);
    try {
      const corps: AjustementCalibrationInput = {
        evaluationId: copie.evaluationId,
        scoreCentiemes: centiemes,
        justification,
      };
      await apiFetch(`/performance/calibration/sessions/${sessionId}/ajustements`, {
        method: 'POST',
        body: corps,
      });
      setOuvert(false);
      setScore('');
      setJustification('');
      ajustee();
    } catch (cause) {
      setErreurs(messagesDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <li className="space-y-2 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-medium">{copie.evalue.nom}</p>
          <p className="text-muted-foreground text-sm">
            {t('copies.contexte', {
              departement: copie.evalue.departement ?? '—',
              evaluateur: copie.evaluateur?.nom ?? '—',
            })}
          </p>
        </div>
        <div className="text-right text-sm">
          <p>{t('copies.score', { score: scoreLisible(copie.scoreCentiemes) })}</p>
          {copie.ajustee ? (
            <p className="text-muted-foreground">
              {t('copies.calcule', { score: scoreLisible(copie.scoreCalculeCentiemes) })}
            </p>
          ) : null}
        </div>
      </div>
      {ajustable ? (
        <Button
          type="button"
          variant="outline"
          aria-expanded={ouvert}
          onClick={() => setOuvert((o) => !o)}
        >
          {t('copies.ajuster')}
        </Button>
      ) : null}
      {ouvert ? (
        <div className="space-y-2">
          <FormField id={idScore} label={t('copies.nouveauScore')} hint={t('copies.scoreAide')}>
            <Input
              id={idScore}
              inputMode="decimal"
              value={score}
              onChange={(e) => setScore(e.target.value)}
            />
          </FormField>
          <FormField
            id={idJustif}
            label={t('copies.justification')}
            hint={t('copies.justificationAide', {
              min: JUSTIFICATION_CALIBRATION_MIN,
              saisis: justification.trim().length,
            })}
          >
            <Textarea
              id={idJustif}
              rows={3}
              maxLength={2000}
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
            />
          </FormField>
          <Button
            type="button"
            disabled={
              envoi ||
              centiemes === null ||
              justification.trim().length < JUSTIFICATION_CALIBRATION_MIN
            }
            onClick={() => void ajuster()}
          >
            {t('copies.enregistrer')}
          </Button>
        </div>
      ) : null}
      {erreurs.length > 0 ? (
        <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
          {erreurs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function Cloture({
  sessionId,
  t,
  close,
}: {
  sessionId: string;
  t: Traduire;
  close: () => void;
}): React.JSX.Element {
  const [erreurs, setErreurs] = React.useState<string[]>([]);
  const cloturer = async (): Promise<void> => {
    setErreurs([]);
    try {
      await apiFetch(`/performance/calibration/sessions/${sessionId}/cloturer`, {
        method: 'POST',
      });
      close();
    } catch (cause) {
      setErreurs(messagesDeRefus(cause, t));
    }
  };
  return (
    <div className="space-y-2">
      <ConfirmDialog
        trigger={<Button type="button">{t('cloture.bouton')}</Button>}
        title={t('cloture.titre')}
        description={t('cloture.description')}
        confirmLabel={t('cloture.confirmer')}
        onConfirm={() => void cloturer()}
      />
      {erreurs.length > 0 ? (
        <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
          {erreurs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
