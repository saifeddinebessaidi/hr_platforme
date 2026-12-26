'use client';

import {
  REFUS_SIMULATION_PRIME,
  etatBareme,
  type SimulationPrime,
  type SimulerPrimeInput,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';
import { formatCurrency, formatNumber, dateFr } from '@/lib/format';

/**
 * Panneau de simulation (`HRP-118`, `CA-1`, `CA-4`, `CA-7`).
 *
 * « Une politique de primes engage un budget conséquent ; la voir avant de
 * la publier évite une mauvaise surprise » — c'est ce panneau qui rend
 * l'écran utile, et il porte **la politique saisie**, pas celle qui est
 * enregistrée : vérifier après avoir appliqué n'est pas vérifier.
 *
 * **L'écran ne demande pas ce que le serveur refusera** (`HRP-097`, même
 * précaution) : un barème incomplet ferme le bouton et le dit, plutôt que
 * de laisser dans les journaux un refus censé signaler autre chose.
 *
 * **Les chiffres viennent du serveur et ne sont pas recomposés ici**
 * (`HRP-096`, `HRP-108`) : total, moyenne et répartition sont calculés par
 * la fonction que `HRP-120` exécutera, et les rejouer au navigateur aurait
 * fait la seconde vérité — celle qu'on lit au moment de décider.
 *
 * **Un montant masqué n'est pas un montant nul** : sous le seuil de
 * ré-identification (`HRP-095`), la ligne reste, son effectif aussi, et
 * c'est le montant qui s'absente avec son motif — afficher « 0 » là où le
 * seuil se tait apprendrait que les lignes muettes valent une à quatre.
 */
export function PanneauSimulation({
  contenu,
  peutSimuler,
}: {
  contenu: SimulerPrimeInput;
  peutSimuler: boolean;
}): React.JSX.Element {
  const t = useTranslations('politiquePrime.simulation');
  const tErreurs = useTranslations('erreurs');

  const [resultat, setResultat] = React.useState<SimulationPrime | null>(null);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const baremeValide = etatBareme(contenu.tranches).valide;

  const simuler = (): void => {
    setErreur(null);
    setEnCours(true);
    apiFetch<SimulationPrime>('/primes/politiques/simuler', { method: 'POST', body: contenu })
      .then((reponse) => {
        setResultat(reponse);
      })
      .catch((cause: unknown) => {
        setResultat(null);
        setErreur(
          cause instanceof ApiError ? (cause.details?.[0]?.rule ?? cause.code) : 'INTERNAL_ERROR',
        );
      })
      .finally(() => setEnCours(false));
  };

  return (
    <section className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4">
      <h2 className="text-lg font-semibold">{t('titre')}</h2>
      <p className="text-muted-foreground text-sm">{t('explication')}</p>

      {peutSimuler ? null : <p className="text-muted-foreground text-sm">{t('sansDroit')}</p>}

      {peutSimuler && !baremeValide ? (
        <p className="text-muted-foreground text-sm">{t('baremeIncomplet')}</p>
      ) : null}

      {peutSimuler ? (
        <Button type="button" onClick={simuler} disabled={enCours || !baremeValide}>
          {t('lancer')}
        </Button>
      ) : null}

      {erreur !== null ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur === REFUS_SIMULATION_PRIME.AUCUNE_CAMPAGNE_FINALISEE
            ? t('sansCampagne')
            : tErreurs(erreur)}
        </p>
      ) : null}

      {resultat === null ? null : <Resultat resultat={resultat} />}
    </section>
  );
}

function Resultat({ resultat }: { resultat: SimulationPrime }): React.JSX.Element {
  const t = useTranslations('politiquePrime.simulation');
  const tMotifs = useTranslations('politiquePrime.ecartes');

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        {t('campagne', {
          nom: resultat.campagne.nom,
          debut: dateFr(resultat.campagne.periodeDebut),
          fin: dateFr(resultat.campagne.periodeFin),
          scores: resultat.campagne.evaluationsFinalisees,
        })}
      </p>

      <dl className="grid gap-4 sm:grid-cols-3">
        <Chiffre
          libelle={t('coutTotal')}
          valeur={
            resultat.totalCentimes === null
              ? t('masque')
              : formatCurrency(resultat.totalCentimes / 100, resultat.devise)
          }
        />
        <Chiffre
          libelle={t('montantMoyen')}
          valeur={
            resultat.moyenneCentimes === null
              ? t('masque')
              : formatCurrency(resultat.moyenneCentimes / 100, resultat.devise)
          }
        />
        <Chiffre
          libelle={t('retenus')}
          valeur={t('surEligibles', {
            retenus: resultat.retenus,
            eligibles: resultat.eligibles,
          })}
        />
      </dl>

      {resultat.motifMasquage === null ? null : (
        <p className="text-muted-foreground text-sm">{t('masquageExplique')}</p>
      )}

      <p className="text-sm">{t('plafonnes', { effectif: resultat.plafonnes })}</p>

      {resultat.ecartes.length === 0 ? null : (
        <ul className="text-muted-foreground space-y-1 text-sm">
          {resultat.ecartes.map((ecart) => (
            <li key={ecart.motif}>
              {t('ecarte', {
                effectif: ecart.effectif,
                motif: tMotifs(ecart.motif.toLowerCase()),
              })}
            </li>
          ))}
        </ul>
      )}

      <table className="w-full text-sm">
        <caption className="sr-only">{t('repartition')}</caption>
        <thead>
          <tr className="text-muted-foreground text-left">
            <th scope="col" className="py-1">
              {t('departement')}
            </th>
            <th scope="col" className="py-1">
              {t('effectif')}
            </th>
            <th scope="col" className="py-1">
              {t('total')}
            </th>
            <th scope="col" className="py-1">
              {t('moyenne')}
            </th>
          </tr>
        </thead>
        <tbody>
          {resultat.parDepartement.map((ligne) => (
            <tr key={ligne.departementId} className="border-border border-t">
              <th scope="row" className="py-1 text-left font-normal">
                {ligne.departement}
              </th>
              <td className="py-1">{formatNumber(ligne.effectif)}</td>
              <td className="py-1">
                {ligne.totalCentimes === null
                  ? t('masque')
                  : formatCurrency(ligne.totalCentimes / 100, resultat.devise)}
              </td>
              <td className="py-1">
                {ligne.moyenneCentimes === null
                  ? t('masque')
                  : formatCurrency(ligne.moyenneCentimes / 100, resultat.devise)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Chiffre({ libelle, valeur }: { libelle: string; valeur: string }): React.JSX.Element {
  return (
    <div className="border-border-soft bg-card shadow-card rounded-xl border p-4">
      <dt className="text-muted-foreground text-sm">{libelle}</dt>
      <dd className="text-xl font-semibold">{valeur}</dd>
    </div>
  );
}
