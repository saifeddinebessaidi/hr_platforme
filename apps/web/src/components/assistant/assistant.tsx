'use client';

import {
  PERMISSION_ASSISTANT,
  progression,
  type EtapeAssistant,
  type EtatAssistant,
  type ProfilEntreprise,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { ParametresConges } from '@/components/conges/parametres-conges';
import { ImportEmployes } from '@/components/employes/import-employes';
import { EditeurGrilles } from '@/components/performance/editeur-grille';
import { ParametresStructure } from '@/components/organisation/parametres-structure';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, apiFetch } from '@/lib/api';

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

  if (!permissions.has(PERMISSION_ASSISTANT)) {
    return <p role="alert">{tErreurs('FORBIDDEN')}</p>;
  }
  if (etat.chargement) return <p role="status">{t('chargement')}</p>;
  if (etat.erreur || !etat.valeur) return <p role="alert">{tErreurs('INTERNAL_ERROR')}</p>;

  const assistant = etat.valeur;
  // `CA-2` — on reprend à la première étape incomplète, sauf si
  // l'administrateur a ouvert une autre.
  const courante = etapeOuverte ?? assistant.reprendreA ?? 'profil';
  const pourcentage = progression(assistant);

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

      <section className="border-border space-y-4 rounded-md border p-4">
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">{t(`etapes.${courante}.titre`)}</h2>
          <p className="text-muted-foreground text-sm">{t(`etapes.${courante}.aide`)}</p>
        </header>

        {courante === 'profil' ? <EtapeProfil onTermine={recharger} /> : null}
        {courante === 'structure' ? <ParametresStructure /> : null}
        {courante === 'import' ? <ImportEmployes /> : null}
        {courante === 'conges' ? <ParametresConges /> : null}
        {courante === 'evaluation' ? <EditeurGrilles /> : null}

        <Passer etape={courante} onPasse={recharger} />
      </section>

      {assistant.acheve ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('acheve')}
        </p>
      ) : null}
    </div>
  );
}

/** Étape 1 : le profil, pré-rempli — jamais un formulaire vide (`CA-3`). */
function EtapeProfil({ onTermine }: { onTermine: () => void }): React.JSX.Element {
  const t = useTranslations('assistant');
  const tErreurs = useTranslations('erreurs');

  const profil = useRessource<ProfilEntreprise>('/assistant/profil', 0);
  const [saisie, setSaisie] = React.useState<ProfilEntreprise | null>(null);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const valeurs = saisie ?? profil.valeur ?? null;
  if (profil.chargement || !valeurs) return <p role="status">{t('chargement')}</p>;

  async function enregistrer(): Promise<void> {
    if (!valeurs) return;
    setEnCours(true);
    setErreur(null);
    try {
      await apiFetch<ProfilEntreprise>('/assistant/profil', {
        method: 'PUT',
        body: { nom: valeurs.nom, fuseau: valeurs.fuseau, devise: valeurs.devise },
      });
      onTermine();
    } catch (cause) {
      setErreur(tErreurs(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR'));
    } finally {
      setEnCours(false);
    }
  }

  const poser = (champ: keyof ProfilEntreprise, valeur: string): void =>
    setSaisie({ ...valeurs, [champ]: valeur });

  return (
    <div className="space-y-4">
      {erreur ? (
        <p role="alert" className="text-destructive-on-surface text-sm">
          {erreur}
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="profil-nom">{t('profil.nom')}</Label>
          <Input
            id="profil-nom"
            value={valeurs.nom}
            onChange={(evenement) => poser('nom', evenement.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="profil-fuseau">{t('profil.fuseau')}</Label>
          <Input
            id="profil-fuseau"
            value={valeurs.fuseau}
            onChange={(evenement) => poser('fuseau', evenement.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="profil-devise">{t('profil.devise')}</Label>
          <Input
            id="profil-devise"
            value={valeurs.devise}
            onChange={(evenement) => poser('devise', evenement.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="profil-pays">{t('profil.pays')}</Label>
          {/*
            Le pays fonde la facturation et la conformité : il se change depuis
            la console opérateur (`HRP-020`), pas depuis un assistant.
          */}
          <Input id="profil-pays" value={valeurs.pays} disabled />
        </div>
      </div>

      <Button type="button" disabled={enCours} onClick={() => void enregistrer()}>
        {t('profil.enregistrer')}
      </Button>
    </div>
  );
}

/** Toute étape se passe, et son report reste visible (`CA-5`). */
function Passer({
  etape,
  onPasse,
}: {
  etape: EtapeAssistant;
  onPasse: () => void;
}): React.JSX.Element {
  const t = useTranslations('assistant');

  async function passer(): Promise<void> {
    try {
      await apiFetch(`/assistant/etapes/${etape}`, {
        method: 'PUT',
        body: { statut: 'PASSEE' },
      });
      onPasse();
    } catch {
      // Un report qui échoue n'est pas une perte : l'étape reste à faire.
    }
  }

  return (
    <Button type="button" variant="ghost" onClick={() => void passer()}>
      {t('passer')}
    </Button>
  );
}
