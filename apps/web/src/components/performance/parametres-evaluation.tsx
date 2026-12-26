'use client';

import type { ParametresEvaluation } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { messagesDeRefus } from './calibration-commun';

/**
 * Paramètres d'évaluation — `HRP-135`, `CA-8`.
 *
 * Deux interrupteurs, **fermés par défaut**. L'étape N+2 est un instantané
 * pris au lancement : la mention le dit, pour qu'on ne cherche pas pourquoi
 * une campagne en cours ne l'applique pas. L'écriture n'est offerte qu'à qui
 * peut configurer ; le serveur répond 403 sinon, et le message le dit.
 */
export function ParametresEvaluationEcran(): React.JSX.Element {
  const t = useTranslations('parametresEvaluation');
  const [version, setVersion] = React.useState(0);
  const lu = useRessource<ParametresEvaluation>('/performance/parametres', version);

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
  return (
    <Formulaire
      key={`${String(lu.valeur.validationN2)}-${String(lu.valeur.calibration)}-${String(version)}`}
      initial={lu.valeur}
      enregistre={() => setVersion((v) => v + 1)}
    />
  );
}

function Formulaire({
  initial,
  enregistre,
}: {
  initial: ParametresEvaluation;
  enregistre: () => void;
}): React.JSX.Element {
  const t = useTranslations('parametresEvaluation');
  const [valeur, setValeur] = React.useState(initial);
  const [erreurs, setErreurs] = React.useState<string[]>([]);
  const [envoi, setEnvoi] = React.useState(false);

  const enregistrer = async (evenement: React.FormEvent): Promise<void> => {
    evenement.preventDefault();
    setEnvoi(true);
    setErreurs([]);
    try {
      await apiFetch('/performance/parametres', { method: 'PUT', body: valeur });
      enregistre();
    } catch (cause) {
      setErreurs(messagesDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={(e) => void enregistrer(e)}>
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('explication')}</p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={valeur.validationN2}
          aria-describedby="aide-n2"
          onChange={(e) => setValeur({ ...valeur, validationN2: e.target.checked })}
        />
        <span>
          {t('validationN2')}
          <span id="aide-n2" className="text-muted-foreground block text-xs">
            {t('validationN2Aide')}
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={valeur.calibration}
          aria-describedby="aide-calibration"
          onChange={(e) => setValeur({ ...valeur, calibration: e.target.checked })}
        />
        <span>
          {t('calibration')}
          <span id="aide-calibration" className="text-muted-foreground block text-xs">
            {t('calibrationAide')}
          </span>
        </span>
      </label>
      {erreurs.length > 0 ? (
        <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
          {erreurs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
      <Button type="submit" disabled={envoi}>
        {t('enregistrer')}
      </Button>
    </form>
  );
}
