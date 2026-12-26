'use client';

import type { SuiviBase, SuiviBases } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { apiFetch, ApiError, type ClientErrorCode } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/**
 * Tableau de suivi des bases (`HRP-136`, `CA-2`, `CA-3`).
 *
 * L'écran **ne juge rien** : l'état de chaque base vient du serveur, qui le
 * dérive de la table des migrations avec la fonction même qu'applique le
 * routeur. Un état non servi est dit **par un mot** (`HRP-054`), et la
 * conséquence — l'entreprise n'est pas servie — est écrite dans le libellé.
 */
export function SuiviBasesConsole(): React.JSX.Element {
  const t = useTranslations('console.bases');
  const tErreurs = useTranslations('erreurs');

  const [suivi, setSuivi] = React.useState<SuiviBases | null>(null);
  const [erreur, setErreur] = React.useState<ClientErrorCode | null>(null);
  const [verification, setVerification] = React.useState(false);

  React.useEffect(() => {
    const controleur = new AbortController();
    apiFetch<SuiviBases>('/console/bases', { signal: controleur.signal })
      .then(setSuivi)
      .catch((cause: unknown) => {
        if (controleur.signal.aborted) return;
        setErreur(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR');
      });
    return () => controleur.abort();
  }, []);

  async function verifier(): Promise<void> {
    setVerification(true);
    setErreur(null);
    try {
      setSuivi(await apiFetch<SuiviBases>('/console/bases/verifier', { method: 'POST' }));
    } catch (cause) {
      setErreur(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR');
    } finally {
      setVerification(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/console/entreprises" className="text-muted-foreground text-sm underline">
          {t('retour')}
        </Link>
        <Button type="button" onClick={() => void verifier()} disabled={verification}>
          {verification ? t('verification') : t('verifier')}
        </Button>
      </div>

      {erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {tErreurs(erreur === 'RESEAU' ? 'RESEAU' : erreur)}
        </p>
      ) : null}

      {suivi ? (
        <>
          <p className="text-sm">
            {t('versionAttendue', { version: suivi.versionAttendue ?? t('aucuneVersion') })}
          </p>
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{t('legende')}</caption>
              <thead>
                <tr className="border-border border-b text-left">
                  <th scope="col" className="py-2 pr-4">
                    {t('colonnes.base')}
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    {t('colonnes.etat')}
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    {t('colonnes.entreprises')}
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    {t('colonnes.migrations')}
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    {t('colonnes.derniere')}
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    {t('colonnes.ecarts')}
                  </th>
                  <th scope="col" className="py-2">
                    {t('colonnes.verifieeLe')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {suivi.bases.map((base) => (
                  <LigneBase key={base.cle ?? ''} base={base} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}

function LigneBase({ base }: { base: SuiviBase }): React.JSX.Element {
  const t = useTranslations('console.bases');
  const servie = base.etat === 'A_JOUR';
  const ecarts = [
    base.manquantes.length > 0 ? t('manquantes', { n: base.manquantes.length }) : null,
    base.inconnues.length > 0 ? t('inconnues', { n: base.inconnues.length }) : null,
  ].filter((ecart): ecart is string => ecart !== null);

  return (
    <tr className="border-border border-b align-top">
      <th scope="row" className="py-2 pr-4 text-left font-medium">
        {base.cle ?? t('partagee')}
      </th>
      <td className={servie ? 'py-2 pr-4' : 'text-destructive py-2 pr-4 font-medium'}>
        {t(`etats.${base.etat.toLowerCase()}`)}
      </td>
      <td className="py-2 pr-4">{base.entreprises}</td>
      <td className="py-2 pr-4">
        {t('migrations', {
          appliquees: base.migrationsAppliquees,
          attendues: base.migrationsAttendues,
        })}
      </td>
      <td className="py-2 pr-4 font-mono text-xs break-all">
        {base.derniereMigration ?? t('aucuneMigration')}
      </td>
      <td className="py-2 pr-4">{ecarts.length > 0 ? ecarts.join(' · ') : t('aucunEcart')}</td>
      <td className="py-2">{formatDateTime(base.verifieeLe)}</td>
    </tr>
  );
}
