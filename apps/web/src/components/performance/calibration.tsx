'use client';

import type {
  CampagneFiche,
  CreerSessionCalibrationInput,
  SessionCalibrationCreee,
  SessionCalibrationResume,
  SuiviCampagne,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, useRessource, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { messagesDeRefus } from './calibration-commun';

export type PorteCalibration = 'GERER' | 'PARTICIPER';

/** La racine de chaque porte : deux préfixes, une permission chacun (`HRP-017`). */
export function racineCalibration(porte: PorteCalibration): {
  api: string;
  ecran: string;
} {
  return porte === 'GERER'
    ? { api: '/performance/calibration/sessions', ecran: '/performance/calibration' }
    : {
        api: '/performance/calibration/mes-sessions',
        ecran: '/performance/calibration/mes-sessions',
      };
}

/**
 * Sessions de calibration — `HRP-135`, `CA-3`, `CA-9`.
 *
 * Vue des RH : toutes les sessions et la création. Vue d'un manager : les
 * seules sessions où il est convié, en lecture — c'est le serveur qui les
 * choisit, la liste ne filtre rien (`HRP-107`).
 */
export function SessionsCalibrationEcran({
  porte,
}: {
  porte: PorteCalibration;
}): React.JSX.Element {
  const t = useTranslations('calibration');
  const racine = racineCalibration(porte);
  const liste = useListe<SessionCalibrationResume>(racine.api, 0);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {porte === 'GERER' ? t('titre') : t('titreParticipant')}
        </h1>
        <p className="text-muted-foreground text-sm">
          {porte === 'GERER' ? t('explication') : t('explicationParticipant')}
        </p>
        {porte === 'GERER' ? (
          <Link href="/performance/parametres" className="text-sm underline">
            {t('parametres')}
          </Link>
        ) : null}
      </div>

      {porte === 'GERER' ? <CreationSession t={t} /> : null}

      <section aria-labelledby="sessions-liste" className="space-y-2">
        <h2 id="sessions-liste" className="text-base font-semibold">
          {t('liste.titre')}
        </h2>
        {liste.erreur ? (
          <p role="alert" className="text-destructive text-sm">
            {t('chargementEchoue')}
          </p>
        ) : liste.chargement ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t('chargement')}
          </p>
        ) : liste.items.length === 0 ? (
          <p className="text-sm">{t('liste.aucune')}</p>
        ) : (
          <ul className="border-border-soft bg-card shadow-card divide-border divide-y rounded-xl border">
            {liste.items.map((session) => (
              <li key={session.id} className="flex flex-wrap justify-between gap-2 p-3">
                <div>
                  <Link href={`${racine.ecran}/${session.id}`} className="font-medium underline">
                    {session.nom}
                  </Link>
                  <p className="text-muted-foreground text-sm">
                    {t('liste.contexte', {
                      campagne: session.campagne.nom,
                      date: formatDate(session.ouverteLe),
                      evaluations: session.evaluations,
                      ajustements: session.ajustements,
                    })}
                  </p>
                </div>
                <span className="text-sm">{t(`statut.${session.statut.toLowerCase()}`)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * Composer une session : une campagne lancée, puis les managers réunis. Les
 * managers proposés viennent du **suivi de la campagne** (`HRP-092`), seule
 * liste qui dise qui a rendu combien de copies — l'écran ne recompte rien.
 */
function CreationSession({ t }: { t: Traduire }): React.JSX.Element {
  const router = useRouter();
  const campagnes = useListe<CampagneFiche>('/performance/campagnes', 0);
  const [campagneId, setCampagneId] = React.useState('');
  const suivi = useRessource<SuiviCampagne>(
    campagneId === '' ? null : `/performance/campagnes/${campagneId}/suivi`,
    0,
  );
  const [nom, setNom] = React.useState('');
  const [evaluateurs, setEvaluateurs] = React.useState<string[]>([]);
  const [erreurs, setErreurs] = React.useState<string[]>([]);
  const [envoi, setEnvoi] = React.useState(false);

  const lancees = campagnes.items.filter((c) => c.statut !== 'BROUILLON');
  const managers = (suivi.valeur?.parEvaluateur ?? []).filter(
    (groupe): groupe is typeof groupe & { id: string } => groupe.id !== null && groupe.rendues > 0,
  );

  const creer = async (evenement: React.FormEvent): Promise<void> => {
    evenement.preventDefault();
    setEnvoi(true);
    setErreurs([]);
    try {
      const corps: CreerSessionCalibrationInput = { campagneId, nom, evaluateurs };
      const cree = await apiFetch<SessionCalibrationCreee>('/performance/calibration/sessions', {
        method: 'POST',
        body: corps,
      });
      router.push(`/performance/calibration/${cree.session.id}`);
    } catch (cause) {
      setErreurs(messagesDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <form
      aria-labelledby="session-creation"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
      onSubmit={(e) => void creer(e)}
    >
      <h2 id="session-creation" className="text-base font-semibold">
        {t('creation.titre')}
      </h2>
      <FormField required id="session-nom" label={t('creation.nom')}>
        <Input
          id="session-nom"
          value={nom}
          maxLength={160}
          required
          onChange={(e) => setNom(e.target.value)}
        />
      </FormField>
      <FormField required id="session-campagne" label={t('creation.campagne')}>
        <Select
          id="session-campagne"
          value={campagneId}
          required
          onChange={(e) => {
            setCampagneId(e.target.value);
            setEvaluateurs([]);
          }}
        >
          <option value="">{t('creation.choisir')}</option>
          {lancees.map((campagne) => (
            <option key={campagne.id} value={campagne.id}>
              {campagne.nom}
            </option>
          ))}
        </Select>
      </FormField>
      {campagneId !== '' ? (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{t('creation.managers')}</legend>
          {suivi.chargement ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t('chargement')}
            </p>
          ) : managers.length === 0 ? (
            <p className="text-sm">{t('creation.aucunManager')}</p>
          ) : (
            managers.map((groupe) => (
              <label key={groupe.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={evaluateurs.includes(groupe.id)}
                  onChange={(e) =>
                    setEvaluateurs((avant) =>
                      e.target.checked
                        ? [...avant, groupe.id]
                        : avant.filter((id) => id !== groupe.id),
                    )
                  }
                />
                {t('creation.manager', { nom: groupe.nom ?? '', rendues: groupe.rendues })}
              </label>
            ))
          )}
          <p className="text-muted-foreground text-xs">{t('creation.managersAide')}</p>
        </fieldset>
      ) : null}
      {erreurs.length > 0 ? (
        <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
          {erreurs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
      <Button
        type="submit"
        disabled={envoi || nom.trim() === '' || campagneId === '' || evaluateurs.length === 0}
      >
        {t('creation.ouvrir')}
      </Button>
    </form>
  );
}
