'use client';

import {
  MOTIF_REOUVERTURE_MIN,
  type DecisionValidationInput,
  type ValidationAttendue,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { messagesDeRefus, scoreLisible } from './calibration-commun';

/**
 * Validation N+2 — `HRP-135`, `CA-1`, `CA-2`.
 *
 * La file vient du serveur et **ne porte aucun sélecteur** : la relation
 * décide (`HRP-081`). Renvoyer exige le motif d'une réouverture — c'est le
 * même geste (`HRP-087`) —, et le compteur de caractères le dit avant que
 * le serveur ne le refuse.
 */
export function ValidationsEvaluationEcran(): React.JSX.Element {
  const t = useTranslations('validationsEvaluation');
  const [version, setVersion] = React.useState(0);
  const liste = useListe<ValidationAttendue>('/performance/validations', version);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('explication')}</p>
        <Link href="/performance/parametres" className="text-sm underline">
          {t('parametres')}
        </Link>
      </div>

      {liste.erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {t('chargementEchoue')}
        </p>
      ) : liste.chargement ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('chargement')}
        </p>
      ) : liste.items.length === 0 ? (
        <p className="text-sm">{t('aucune')}</p>
      ) : (
        <ul className="border-border-soft bg-card shadow-card divide-border divide-y rounded-xl border">
          {liste.items.map((ligne) => (
            <LigneValidation
              key={ligne.evaluationId}
              ligne={ligne}
              t={t}
              decidee={() => setVersion((v) => v + 1)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function LigneValidation({
  ligne,
  t,
  decidee,
}: {
  ligne: ValidationAttendue;
  t: Traduire;
  decidee: () => void;
}): React.JSX.Element {
  const [renvoi, setRenvoi] = React.useState(false);
  const [motif, setMotif] = React.useState('');
  const [erreurs, setErreurs] = React.useState<string[]>([]);
  const [envoi, setEnvoi] = React.useState(false);
  const idMotif = `motif-${ligne.evaluationId}`;

  const decider = async (corps: DecisionValidationInput): Promise<void> => {
    setEnvoi(true);
    setErreurs([]);
    try {
      await apiFetch(`/performance/validations/${ligne.evaluationId}`, {
        method: 'POST',
        body: corps,
      });
      decidee();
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
          <p className="font-medium">{ligne.evalue.nom}</p>
          <p className="text-muted-foreground text-sm">
            {t('ligne.contexte', {
              campagne: ligne.campagne.nom,
              evaluateur: ligne.evaluateur?.nom ?? t('ligne.sansEvaluateur'),
              date: formatDate(ligne.soumiseLe),
            })}
          </p>
          <p className="text-sm">
            {t('ligne.score', {
              score: scoreLisible(ligne.scoreCentiemes),
              max: String(ligne.echelle.max),
            })}
          </p>
          <p className="text-muted-foreground text-xs">
            {t(`source.${ligne.source.toLowerCase()}`)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/performance/validations/${ligne.evaluationId}`}
            className="text-sm underline"
          >
            {t('ligne.relire')}
          </Link>
          <Button
            type="button"
            disabled={envoi}
            onClick={() => void decider({ decision: 'VALIDER' })}
          >
            {t('ligne.valider')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={envoi}
            aria-expanded={renvoi}
            onClick={() => setRenvoi((r) => !r)}
          >
            {t('ligne.renvoyer')}
          </Button>
        </div>
      </div>
      {renvoi ? (
        <div className="space-y-2">
          <FormField
            id={idMotif}
            label={t('renvoi.motif')}
            hint={t('renvoi.aide', { min: MOTIF_REOUVERTURE_MIN, saisis: motif.trim().length })}
          >
            <Textarea
              id={idMotif}
              rows={3}
              maxLength={1000}
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
            />
          </FormField>
          <Button
            type="button"
            disabled={envoi || motif.trim().length < MOTIF_REOUVERTURE_MIN}
            onClick={() => void decider({ decision: 'RENVOYER', motif })}
          >
            {t('renvoi.confirmer')}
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
