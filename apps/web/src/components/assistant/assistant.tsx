'use client';

import {
  PERMISSION_ASSISTANT,
  nomDuPays,
  progression,
  type EtapeAssistant,
  type EtatAssistant,
  type ProfilEntreprise,
} from '@hrp/shared';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { ParametresConges } from '@/components/conges/parametres-conges';
import { ImportEmployes } from '@/components/employes/import-employes';
import { EditeurGrilles } from '@/components/performance/editeur-grille';
import { ParametresStructure } from '@/components/organisation/parametres-structure';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';

/**
 * Écran `PLT-SET-001` — assistant de mise en route (HRP-048).
 *
 * **Chaque étape monte l'écran existant, elle ne le réécrit pas** (`CA-6`) :
 * la structure est `CFG-SET-001`, l'import est celui de `HRP-047`, les congés
 * `CFG-LEA-001` (`HRP-057`) et l'évaluation `PERF-TPL-001` (`HRP-077`). Les
 * recopier ici ferait deux versions du même formulaire, dont une finirait par
 * ne plus recevoir les corrections de l'autre.
 *
 * L'avancement vient du serveur, qui le **déduit** des données : cocher une
 * étape à l'écran ne rend pas l'entreprise prête, et l'écran ne prétend pas le
 * contraire.
 */

export function Assistant(): React.JSX.Element {
  const t = useTranslations('assistant');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();

  const [version, setVersion] = React.useState(0);
  const [etapeOuverte, setEtapeOuverte] = React.useState<EtapeAssistant | null>(null);
  const etat = useRessource<EtatAssistant>('/assistant', version);

  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);

  // Recharger l'avancement ne doit pas démonter l'étape affichée.
  const [dernier, setDernier] = React.useState<EtatAssistant | null>(null);
  if (etat.valeur && etat.valeur !== dernier) setDernier(etat.valeur);

  if (!permissions.has(PERMISSION_ASSISTANT)) {
    return <p role="alert">{tErreurs('FORBIDDEN')}</p>;
  }
  if (etat.chargement && !dernier) return <p role="status">{t('chargement')}</p>;
  if (!dernier) return <p role="alert">{tErreurs('INTERNAL_ERROR')}</p>;

  const assistant = dernier;
  // `CA-2` — on reprend à la première étape incomplète, sauf si
  // l'administrateur a ouvert une autre.
  const courante = etapeOuverte ?? assistant.reprendreA ?? 'profil';
  const pourcentage = progression(assistant);
  const livrees = assistant.etapes.filter((etape) => etape.livre);
  const rang = livrees.findIndex((etape) => etape.etape === courante);

  function ouvrir(position: number): void {
    const etape = livrees[position];
    if (etape) setEtapeOuverte(etape.etape);
  }

  /**
   * Avance d'une étape. Le profil est la seule qui se **déclare** relue ; les
   * autres se déduisent de ce qui existe, et avancer ne les coche pas.
   */
  async function suivant(): Promise<void> {
    ouvrir(rang + 1);
    if (courante === 'profil') {
      try {
        await apiFetch('/assistant/etapes/profil', {
          method: 'PUT',
          body: { statut: 'TERMINEE' },
        });
      } catch {
        // L'étape reste à relire ; rien n'est perdu.
      }
    }
    // Ce qui vient d'être créé dans l'étape fait avancer la barre.
    recharger();
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex items-center justify-between text-sm">
          <span>{t('progression', { faites: assistant.terminees, total: assistant.total })}</span>
          <span>{t('pourcentage', { valeur: pourcentage })}</span>
        </div>
        <div
          role="progressbar"
          aria-valuenow={pourcentage}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={t('progressionLegende')}
          className="bg-muted h-2 w-full overflow-hidden rounded-full"
        >
          <div className="bg-primary h-full" style={{ width: `${String(pourcentage)}%` }} />
        </div>
      </div>

      <ol className="flex flex-wrap gap-2">
        {assistant.etapes.map((etape, index) => (
          <li key={etape.etape}>
            <Button
              type="button"
              variant={etape.etape === courante ? 'default' : 'outline'}
              disabled={!etape.livre}
              onClick={() => setEtapeOuverte(etape.etape)}
            >
              {t('etapeNumero', { numero: index + 1 })} — {t(`etapes.${etape.etape}.titre`)}
              {etape.statut === 'TERMINEE' ? ' ✓' : null}
            </Button>
          </li>
        ))}
      </ol>

      <section className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4">
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">{t(`etapes.${courante}.titre`)}</h2>
          <p className="text-muted-foreground text-sm">{t(`etapes.${courante}.aide`)}</p>
        </header>

        {courante === 'profil' ? <EtapeProfil /> : null}
        {courante === 'structure' ? <ParametresStructure /> : null}
        {courante === 'import' ? <ImportEmployes /> : null}
        {courante === 'conges' ? <ParametresConges /> : null}
        {courante === 'evaluation' ? <EditeurGrilles /> : null}

        <footer className="border-border-soft flex justify-between gap-2 border-t pt-4">
          {rang > 0 ? (
            <Button type="button" variant="outline" onClick={() => ouvrir(rang - 1)}>
              <ArrowLeft aria-hidden="true" />
              {t('precedent')}
            </Button>
          ) : (
            <span />
          )}
          {rang < livrees.length - 1 ? (
            <Button type="button" onClick={() => void suivant()}>
              {t('suivant')}
              <ArrowRight aria-hidden="true" />
            </Button>
          ) : (
            <Button asChild>
              <Link href="/tableau-de-bord">{t('terminer')}</Link>
            </Button>
          )}
        </footer>
      </section>

      {assistant.acheve ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('acheve')}
        </p>
      ) : null}
    </div>
  );
}

/** Étape 1 : ce que l'éditeur a saisi à la création, à relire — pas à refaire. */
function EtapeProfil(): React.JSX.Element {
  const t = useTranslations('assistant');
  const tErreurs = useTranslations('erreurs');
  const profil = useRessource<ProfilEntreprise>('/assistant/profil', 0);

  if (profil.chargement) return <p role="status">{t('chargement')}</p>;
  if (!profil.valeur) return <p role="alert">{tErreurs(profil.erreur ?? 'INTERNAL_ERROR')}</p>;

  const { nom, pays, fuseau, devise } = profil.valeur;
  const lignes = [
    ['nom', nom],
    ['pays', nomDuPays(pays)],
    ['fuseau', fuseau],
    ['devise', devise],
  ] as const;

  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      {lignes.map(([cle, valeur]) => (
        <div key={cle} className="border-border-soft bg-muted/40 rounded-lg border px-4 py-3">
          <dt className="text-muted-foreground text-xs">{t(`profil.${cle}`)}</dt>
          <dd className="mt-1 font-medium">{valeur}</dd>
        </div>
      ))}
    </dl>
  );
}
