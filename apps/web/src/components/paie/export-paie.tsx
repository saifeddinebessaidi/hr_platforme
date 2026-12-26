'use client';

import {
  REFUS_PAIE,
  ajouterMois,
  decalerDeJours,
  type ApercuExportPaie,
  type FormatExportPaie,
  type NatureElementPaie,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import type { Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch, apiTelecharger } from '@/lib/api';

/** Le mois civil précédent : la période qu'on exporte presque toujours. */
function moisPrecedent(): { du: string; au: string } {
  const aujourdHui = new Date().toISOString().slice(0, 10);
  const premierDuMois = `${aujourdHui.slice(0, 8)}01`;
  return { du: ajouterMois(premierDuMois, -1), au: decalerDeJours(premierDuMois, -1) };
}

/**
 * Export des éléments de paie — `HRP-134`, `CA-1`.
 *
 * **L'écran ne compose rien** : l'aperçu et le fichier viennent du même
 * calcul au serveur, sous la portée de qui exporte. Ce qui doit être dit
 * avant de télécharger l'est ici : la période est celle de l'**enregistrement**
 * — un congé validé en mars pour juillet part dans l'export de mars, une
 * annulation d'avril dans celui d'avril, en correction (`CA-7`).
 */
export function ExportPaieEcran(): React.JSX.Element {
  const t = useTranslations('exportPaie');
  const [periode, setPeriode] = React.useState(moisPrecedent);
  const [apercu, setApercu] = React.useState<ApercuExportPaie | null>(null);
  const [erreurs, setErreurs] = React.useState<string[]>([]);
  const [occupe, setOccupe] = React.useState(false);

  const changer = (champ: 'du' | 'au', valeur: string): void => {
    setPeriode((avant) => ({ ...avant, [champ]: valeur }));
    setApercu(null);
  };

  const requete = `du=${periode.du}&au=${periode.au}`;

  const executer = async (geste: () => Promise<void>): Promise<void> => {
    setOccupe(true);
    setErreurs([]);
    try {
      await geste();
    } catch (cause) {
      setErreurs(messagesDeRefus(cause, t));
    } finally {
      setOccupe(false);
    }
  };

  const previsualiser = (): Promise<void> =>
    executer(async () => {
      setApercu(await apiFetch<ApercuExportPaie>(`/paie/apercu?${requete}`));
    });

  const telecharger = (format: FormatExportPaie): Promise<void> =>
    executer(() =>
      apiTelecharger(
        `/paie/export?${requete}&format=${format}`,
        `elements-paie-${periode.du}-${periode.au}.${format}`,
      ),
    );

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('explication')}</p>
      </div>

      <form
        className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void previsualiser();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="paie-du" label={t('du')}>
            <Input
              id="paie-du"
              type="date"
              value={periode.du}
              required
              onChange={(e) => changer('du', e.target.value)}
            />
          </FormField>
          <FormField id="paie-au" label={t('au')}>
            <Input
              id="paie-au"
              type="date"
              value={periode.au}
              required
              onChange={(e) => changer('au', e.target.value)}
            />
          </FormField>
        </div>
        <p className="text-muted-foreground text-xs">{t('periodeAide')}</p>
        <Button type="submit" variant="outline" disabled={occupe}>
          {t('previsualiser')}
        </Button>
      </form>

      {erreurs.length > 0 ? (
        <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
          {erreurs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}

      {apercu ? (
        <section
          aria-labelledby="paie-apercu"
          className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
        >
          <h2 id="paie-apercu" className="text-base font-semibold">
            {t('apercu.titre')}
          </h2>
          <dl className="grid grid-cols-[1fr_max-content] gap-x-4 gap-y-1 text-sm sm:max-w-sm">
            <dt>{t('apercu.conges')}</dt>
            <dd className="text-right tabular-nums">{apercu.conges}</dd>
            <dt>{t('apercu.primes')}</dt>
            <dd className="text-right tabular-nums">{apercu.primes}</dd>
            <dt>{t('apercu.corrections')}</dt>
            <dd className="text-right tabular-nums">{apercu.corrections}</dd>
            <dt>{t('apercu.matricules')}</dt>
            <dd className="text-right tabular-nums">{apercu.matricules}</dd>
          </dl>
          {apercu.domainesFermes.map((domaine: NatureElementPaie) => (
            <p key={domaine} className="text-sm">
              {t(`domaineFerme.${domaine.toLowerCase()}`)}
            </p>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={occupe} onClick={() => void telecharger('csv')}>
              {t('telechargerCsv')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={occupe}
              onClick={() => void telecharger('json')}
            >
              {t('telechargerJson')}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function messagesDeRefus(cause: unknown, t: Traduire): string[] {
  if (!(cause instanceof ApiError)) return [t('refus.reseau')];
  const regles = (cause.details ?? []).map((d) => d.rule);
  if (regles.includes(REFUS_PAIE.PERIODE_INVERSEE)) return [t('refus.periodeInversee')];
  if (regles.includes(REFUS_PAIE.PERIODE_TROP_LONGUE)) return [t('refus.periodeTropLongue')];
  if (cause.status === 429) return [t('refus.tropDExports')];
  return [t('refus.inattendu')];
}
