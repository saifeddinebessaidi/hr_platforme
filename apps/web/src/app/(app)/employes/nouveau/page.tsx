import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { FormulaireEmploye } from '@/components/employes/formulaire-employe';

/**
 * Écran `EMP-PRO-002` — création d'un dossier (HRP-039, HRP-115).
 *
 * Page serveur minimale : elle pose le titre et monte le formulaire. Les
 * droits ne sont pas vérifiés ici — **masquer n'est jamais protéger**
 * (`HRP-031`) : quiconque tape l'URL sans `employes.fiche.creer` reçoit un
 * 403 de l'API, qui est la seule chose qui compte.
 *
 * `?demandePosteId=` branche le pré-remplissage de `HRP-115` (`CA-1`).
 * **Dans l'URL et non dans un état de navigation** : la page se recharge, se
 * partage et revient par la touche « précédent » sans perdre d'où elle vient
 * (`HRP-041`, `HRP-052`) — et un identifiant inconnu n'ouvre rien, c'est le
 * serveur qui refuse.
 */
export default async function NouvelEmployePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('employes');
  const parametres = await searchParams;
  const brut = parametres['demandePosteId'];
  const demandePosteId = typeof brut === 'string' && brut.length > 0 ? brut : undefined;

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titreCreation')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitreCreation')}</p>
      </header>

      <FormulaireEmploye {...(demandePosteId ? { demandePosteId } : {})} />
    </div>
  );
}
