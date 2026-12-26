import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { HistoriquePerformance } from '@/components/performance/historique-performance';
import { MesEvaluationsEcran } from '@/components/performance/mon-evaluation';

/**
 * Écran `PERF-ME-001` — « mon évaluation » (HRP-090, `RG-EVA-08`).
 *
 * Sous `/moi/` comme les autres écrans de l'espace personnel : l'endpoint
 * résout le dossier depuis la session, et la garde de `HRP-068` refuse tout
 * identifiant d'employé — faire découvrir le sien à l'employé serait un
 * détour, et une occasion d'essayer celui du voisin.
 */
export default async function MesEvaluationsPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('monEvaluation');
  const tHistorique = await getTranslations('historiquePerformance');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <MesEvaluationsEcran />

      {/*
        `HRP-094` — mon parcours, sur **la page où je lis déjà mes
        évaluations** et non derrière une entrée de menu à part : l'entrée
        « Performance » y conduit déjà (`HRP-090`), et une seconde aurait
        coupé en deux une lecture qui se fait d'un trait (`HRP-092`, même
        arbitrage sur le suivi de campagne).

        Aucun identifiant ne voyage : le composant appelle
        `/moi/performance/historique`, qui résout le dossier depuis la
        session (`HRP-068`).
      */}
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">{tHistorique('titre')}</h2>
        <HistoriquePerformance />
      </section>
    </div>
  );
}
