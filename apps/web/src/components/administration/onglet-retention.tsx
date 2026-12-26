'use client';

import {
  MOIS_MAX,
  MOIS_MIN,
  type CategorieRetention,
  type LigneRapportRetention,
  type PolitiqueComplete,
  type PolitiqueRetention,
  type RapportRetention,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { BandeauActions } from '@/components/organisation/elements';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { messageDErreur, useActions, useListe, useRessource } from './confidentialite-commun';
import { dateFr } from '@/lib/format';

/**
 * Onglet « Rétention » de `CFG-PRV-001` (`HRP-099`, `CA-1`, `CA-5`).
 *
 * **Les six catégories sont toujours affichées**, réglées ou non. N'afficher
 * que les durées posées aurait laissé croire que les autres se purgent, alors
 * que c'est exactement l'inverse : une entreprise qui n'a rien décidé ne perd
 * rien.
 *
 * **Rien ne s'enregistre sans aperçu** (`HRP-057`, `HRP-098`, même
 * engagement) : le bouton de confirmation n'existe pas avant que le serveur
 * ait dit combien de lignes cette durée purgerait **aujourd'hui**. Et c'est
 * bien la durée *proposée* qui est simulée, pas celle qui est en vigueur —
 * saisir des mois là où on pensait des années est précisément la faute que
 * l'aperçu existe pour arrêter.
 *
 * **Le traitement et l'ancrage sont montrés, jamais choisis** : ils sont
 * déclarés par la catégorie (`HRP-099`, registre partagé), et proposer de
 * *supprimer* les évaluations aurait fait disparaître les agrégats que `CA-3`
 * demande de conserver.
 *
 * **Débrancher est un geste, pas un champ vidé** : le bouton le nomme, et le
 * serveur reçoit `null` — une case laissée vide se lit comme un oubli de
 * saisie.
 */
export function OngletRetention({
  peutConfigurer,
}: {
  peutConfigurer: boolean;
}): React.JSX.Element {
  const t = useTranslations('confidentialite');
  const tErreurs = useTranslations('erreurs');

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);

  const politique = useRessource<PolitiqueComplete>('/confidentialite/retention', version);
  const apercu = useRessource<RapportRetention>('/confidentialite/retention/apercu', version);
  const passages = useListe<RapportRetention>('/confidentialite/retention/passages', version);
  const actions = useActions(recharger, t, tErreurs);

  const [edite, setEdite] = React.useState<CategorieRetention | null>(null);
  const [mois, setMois] = React.useState('');
  const [simulation, setSimulation] = React.useState<LigneRapportRetention | null>(null);
  const [erreurSimulation, setErreurSimulation] = React.useState<string | null>(null);

  const lignes = politique.valeur?.categories ?? [];
  const echues = (categorie: CategorieRetention): number | null =>
    apercu.valeur?.categories.find((ligne) => ligne.categorie === categorie)?.lignes ?? null;

  function ouvrir(ligne: PolitiqueRetention): void {
    setEdite(ligne.categorie);
    setMois(ligne.mois === null ? String(ligne.moisIndicatifs) : String(ligne.mois));
    setSimulation(null);
    setErreurSimulation(null);
    actions.oublier();
  }

  function fermer(): void {
    setEdite(null);
    setSimulation(null);
    setErreurSimulation(null);
  }

  /** La durée saisie, ou `null` si elle est hors bornes — le bouton reste fermé. */
  const moisSaisis = (): number | null => {
    const valeur = Number(mois);
    if (!Number.isInteger(valeur) || valeur < MOIS_MIN || valeur > MOIS_MAX) return null;
    return valeur;
  };

  async function simuler(categorie: CategorieRetention, valeur: number | null): Promise<void> {
    setErreurSimulation(null);
    setSimulation(null);
    try {
      setSimulation(
        await apiFetch<LigneRapportRetention>('/confidentialite/retention/simuler', {
          method: 'POST',
          body: { categorie, mois: valeur },
        }),
      );
    } catch (cause) {
      setErreurSimulation(messageDErreur(cause, t, tErreurs));
    }
  }

  async function enregistrer(categorie: CategorieRetention, valeur: number | null): Promise<void> {
    const fait = await actions.agir(
      () =>
        apiFetch('/confidentialite/retention', {
          method: 'PATCH',
          body: { categorie, mois: valeur },
        }),
      valeur === null ? t('retention.debranchee') : t('retention.enregistree'),
    );
    if (fait) fermer();
  }

  const dernier = passages.items[0] ?? null;

  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">{t('retention.avertissementJuridique')}</p>

      <BandeauActions erreur={actions.erreur} succes={actions.succes} />

      <div className="relative overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{t('retention.legende')}</caption>
          <thead>
            <tr className="border-border border-b text-left">
              <th scope="col" className="py-2 pr-4 font-medium">
                {t('retention.colonnes.categorie')}
              </th>
              <th scope="col" className="py-2 pr-4 font-medium">
                {t('retention.colonnes.traitement')}
              </th>
              <th scope="col" className="py-2 pr-4 font-medium">
                {t('retention.colonnes.ancrage')}
              </th>
              <th scope="col" className="py-2 pr-4 font-medium">
                {t('retention.colonnes.duree')}
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                {t('retention.colonnes.echues')}
              </th>
              <th scope="col" className="py-2 font-medium">
                <span className="sr-only">{t('retention.colonnes.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lignes.map((ligne) => (
              <tr key={ligne.categorie} className="border-border/60 border-b align-top">
                <th scope="row" className="py-3 pr-4 text-left font-medium">
                  {t(`retention.categories.${ligne.categorie}`)}
                  {ligne.attendLeDepart ? (
                    <span className="text-muted-foreground block text-xs font-normal">
                      {t('retention.attendLeDepart')}
                    </span>
                  ) : null}
                </th>
                <td className="py-3 pr-4">
                  {t(`retention.traitements.${ligne.traitement.toLowerCase()}`)}
                </td>
                <td className="py-3 pr-4">
                  {t(`retention.ancrages.${ligne.ancrage.toLowerCase()}`)}
                </td>
                <td className="py-3 pr-4">
                  {ligne.mois === null
                    ? t('retention.nonReglee', { mois: ligne.moisIndicatifs })
                    : t('retention.enMois', { mois: ligne.mois })}
                </td>
                <td className="py-3 pr-4 text-right tabular-nums">
                  {echues(ligne.categorie) ?? '—'}
                </td>
                <td className="py-3">
                  {peutConfigurer && edite !== ligne.categorie ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => ouvrir(ligne)}>
                      {t('retention.regler')}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {edite === null ? null : (
        <section
          aria-label={t('retention.edition.legende')}
          className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
        >
          <h2 className="font-medium">
            {t('retention.edition.titre', { categorie: t(`retention.categories.${edite}`) })}
          </h2>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <label htmlFor="retention-mois" className="block text-sm font-medium">
                {t('retention.edition.mois')}
              </label>
              <Input
                id="retention-mois"
                type="number"
                inputMode="numeric"
                min={MOIS_MIN}
                max={MOIS_MAX}
                value={mois}
                onChange={(evenement) => {
                  setMois(evenement.target.value);
                  // Un aperçu décrit une durée précise : la changer le périme.
                  setSimulation(null);
                }}
                className="w-32"
              />
            </div>

            <Button
              type="button"
              variant="outline"
              disabled={moisSaisis() === null}
              onClick={() => void simuler(edite, moisSaisis())}
            >
              {t('retention.edition.simuler')}
            </Button>

            <Button type="button" variant="ghost" onClick={fermer}>
              {t('retention.edition.annuler')}
            </Button>
          </div>

          {erreurSimulation === null ? null : (
            <p role="alert" className="text-destructive text-sm">
              {erreurSimulation}
            </p>
          )}

          {simulation === null ? (
            <p className="text-muted-foreground text-sm">{t('retention.edition.avantApercu')}</p>
          ) : (
            <div className="space-y-2">
              <p role="status" className="text-sm">
                {t('retention.edition.apercu', {
                  lignes: simulation.lignes,
                  coupure: simulation.coupure ?? '—',
                  traitement: t(`retention.traitements.${simulation.traitement.toLowerCase()}`),
                })}
              </p>
              <Button
                type="button"
                disabled={actions.enCours}
                onClick={() => void enregistrer(edite, moisSaisis())}
              >
                {t('retention.edition.confirmer')}
              </Button>
            </div>
          )}

          <p className="border-border border-t pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={actions.enCours}
              onClick={() => void enregistrer(edite, null)}
            >
              {t('retention.edition.debrancher')}
            </Button>
            <span className="text-muted-foreground mt-1 block text-xs">
              {t('retention.edition.debrancherAide')}
            </span>
          </p>
        </section>
      )}

      <section aria-label={t('retention.passages.legende')} className="space-y-2">
        <h2 className="font-medium">{t('retention.passages.titre')}</h2>
        {dernier === null ? (
          <p className="text-muted-foreground text-sm">{t('retention.passages.aucun')}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {passages.items.map((rapport) => (
              <li key={rapport.execute}>
                {t('retention.passages.ligne', {
                  date: dateFr(rapport.execute),
                  total: rapport.total,
                })}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
