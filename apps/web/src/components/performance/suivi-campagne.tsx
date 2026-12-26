'use client';

import { pourcentDe, type GroupeSuivi, type SuiviCampagne, type SyntheseSuivi } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { apiFetch, ApiError } from '@/lib/api';
import { formatNumber } from '@/lib/format';

/**
 * Écran `PERF-OVR-001` — suivi d'une campagne (HRP-092, `EXI-PER-08`).
 *
 * Cinq décisions le portent.
 *
 * **Un appel, pas trois** (`HRP-069`, `HRP-081`) : synthèse, managers et
 * départements arrivent ensemble, et les relances du jour avec eux. Les
 * séparer aurait permis d'afficher le tableau sans savoir qui a déjà été
 * prévenu — c'est-à-dire de relancer à l'aveugle.
 *
 * **Aucun chiffre n'est recalculé ici** (`HRP-082`, même engagement) : le
 * taux, le retard et le délai moyen viennent du serveur, et `pourcentDe`
 * est la fonction qu'il utilise lui-même. Deux calculs séparés auraient
 * affiché 82 % dans la synthèse et 83 % sur la ligne qui la compose.
 *
 * **Le retard est un mot, pas une couleur** (`HRP-081`, `HRP-054`) : une
 * pastille rouge seule est invisible pour qui ne distingue pas les
 * couleurs, et absente d'un lecteur d'écran.
 *
 * **Une relance déjà envoyée grise le bouton et le dit** (`CA-4`) : un
 * bouton absent n'est pas une réponse (`HRP-064`), et un bouton actif qui
 * mène à un refus fait découvrir la règle après coup.
 *
 * **La ligne sans évaluateur n'a pas de bouton** : il n'y a personne à
 * relancer. Elle renvoie à ce qu'il faut faire — reconfier le dossier
 * (`RG-EVA-01`, `HRP-088`) — plutôt que de proposer un geste sans effet.
 */
export function SuiviDeCampagne({ campagneId }: { campagneId: string }): React.JSX.Element {
  const t = useTranslations('suiviCampagne');
  const tErreurs = useTranslations('erreurs');

  const [vue, setVue] = React.useState<SuiviCampagne | null>(null);
  const [erreur, setErreur] = React.useState<string | null>(null);
  // Deux formes de refus et non une : le serveur **nomme une règle** quand
  // il en a une (`HRP-061`), et sa phrase est alors celle de la règle ; une
  // panne ordinaire retombe sur le catalogue d'erreurs. Les confondre
  // aurait cherché « refus.INTERNAL_ERROR » dans les traductions.
  const [refus, setRefus] = React.useState<{ regle: string | null; code: string } | null>(null);
  const [envoiEnCours, setEnvoiEnCours] = React.useState<string | null>(null);

  const charger = React.useCallback(() => {
    apiFetch<SuiviCampagne>(`/performance/campagnes/${campagneId}/suivi`)
      .then((recu) => {
        setVue(recu);
        setErreur(null);
      })
      .catch((cause: unknown) => {
        setErreur(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR');
      });
  }, [campagneId]);

  React.useEffect(charger, [charger]);

  const relancer = async (evaluateurId: string): Promise<void> => {
    setEnvoiEnCours(evaluateurId);
    setRefus(null);
    try {
      await apiFetch(`/performance/campagnes/${campagneId}/relancer`, {
        method: 'POST',
        body: { evaluateurId },
      });
      charger();
    } catch (cause: unknown) {
      // Le serveur dit **pourquoi** : « déjà relancé » s'attend, « sans
      // objet » se relit dans la colonne d'à côté (`HRP-061`, `HRP-064`).
      setRefus(
        cause instanceof ApiError
          ? { regle: regleDe(cause), code: cause.code }
          : { regle: null, code: 'INTERNAL_ERROR' },
      );
    } finally {
      setEnvoiEnCours(null);
    }
  };

  if (erreur !== null) return <p role="alert">{tErreurs(erreur)}</p>;
  if (vue === null) return <p role="status">{t('chargement')}</p>;

  const dejaRelances = new Set(vue.relancesDuJour);

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{vue.campagne.nom}</h1>
        <p className="text-muted-foreground text-sm">
          {t(`statuts.${vue.campagne.statut.toLowerCase()}`)}
        </p>
      </header>

      <Synthese synthese={vue.synthese} />

      {refus === null ? null : (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus.regle === null ? tErreurs(refus.code) : t(`refus.${refus.regle}`)}
        </p>
      )}

      <Tableau
        titre={t('parManager')}
        colonne={t('colonneManager')}
        sansNom={t('sansEvaluateur')}
        groupes={vue.parEvaluateur}
        relance={{
          possible: vue.campagne.statut === 'LANCEE',
          dejaRelances,
          enCours: envoiEnCours,
          onRelancer: relancer,
        }}
      />

      <Tableau
        titre={t('parDepartement')}
        colonne={t('colonneDepartement')}
        sansNom={t('sansDepartement')}
        groupes={vue.parDepartement}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Synthèse — CA-1, CA-6
// ---------------------------------------------------------------------------

function Synthese({ synthese }: { synthese: SyntheseSuivi }): React.JSX.Element {
  const t = useTranslations('suiviCampagne');
  const texte = t('progression', {
    finalisees: synthese.progression.finalisees,
    total: synthese.progression.total,
    taux: pourcentDe(synthese.progression.pourcentageCentiemes),
  });

  return (
    <section aria-labelledby="synthese" className="space-y-3">
      <h2 id="synthese" className="text-lg font-semibold">
        {t('synthese')}
      </h2>

      {/* La barre porte son compte **en toutes lettres** (`HRP-081`) : une
          barre seule ne se lit ni au clavier ni à voix haute. */}
      <div
        role="progressbar"
        aria-label={t('progressionLabel')}
        aria-valuemin={0}
        aria-valuemax={synthese.progression.total}
        aria-valuenow={synthese.progression.finalisees}
        aria-valuetext={texte}
        className="bg-muted h-2 w-full overflow-hidden rounded-full"
      >
        <div
          className="bg-primary h-full"
          style={{
            inlineSize: `${String(pourcentDe(synthese.progression.pourcentageCentiemes))}%`,
          }}
        />
      </div>
      <p className="text-sm">{texte}</p>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {/* `CA-1` — le décompte de jours n'existe que sur une campagne
            lancée : devant une campagne close, il décrirait une attente qui
            n'a plus lieu d'être (`CA-6`). */}
        {synthese.joursRestants === null ? null : (
          <Chiffre
            libelle={t('joursRestants')}
            valeur={
              synthese.joursRestants >= 0
                ? t('jours', { jours: synthese.joursRestants })
                : t('joursDepasses', { jours: -synthese.joursRestants })
            }
          />
        )}
        <Chiffre libelle={t('rendues')} valeur={String(synthese.rendues)} />
        <Chiffre libelle={t('enRetard')} valeur={String(synthese.enRetard)} />
        <Chiffre libelle={t('delaiMoyen')} valeur={delai(synthese.delaiMoyenCentiemes, t)} />
      </dl>

      {/* `CA-1`, `CA-6` — le compte par statut, tous statuts présents, les
          non réalisées comprises. */}
      <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {Object.entries(synthese.parStatut).map(([statut, nombre]) => (
          <li key={statut}>
            {t(`statutsEvaluation.${statut.toLowerCase()}`)} : {nombre}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Chiffre({ libelle, valeur }: { libelle: string; valeur: string }): React.JSX.Element {
  return (
    <div className="border-border-soft bg-card shadow-card rounded-xl border p-4">
      <dt className="text-muted-foreground text-sm">{libelle}</dt>
      <dd className="text-lg font-semibold">{valeur}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Détail — CA-2, CA-3
// ---------------------------------------------------------------------------

interface Relance {
  possible: boolean;
  dejaRelances: ReadonlySet<string>;
  enCours: string | null;
  onRelancer: (evaluateurId: string) => void;
}

function Tableau({
  titre,
  colonne,
  sansNom,
  groupes,
  relance,
}: {
  titre: string;
  colonne: string;
  sansNom: string;
  groupes: readonly GroupeSuivi[];
  relance?: Relance | undefined;
}): React.JSX.Element {
  const t = useTranslations('suiviCampagne');
  const identifiant = titre.replace(/\s/g, '-').toLowerCase();

  return (
    <section aria-labelledby={identifiant} className="space-y-3">
      <h2 id={identifiant} className="text-lg font-semibold">
        {titre}
      </h2>

      {groupes.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucuneLigne')}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-border border-b text-left">
                <th scope="col" className="py-2 pr-3">
                  {colonne}
                </th>
                <th scope="col" className="py-2 pr-3">
                  {t('colonneAttribuees')}
                </th>
                <th scope="col" className="py-2 pr-3">
                  {t('colonneRendues')}
                </th>
                <th scope="col" className="py-2 pr-3">
                  {t('colonneEnRetard')}
                </th>
                <th scope="col" className="py-2 pr-3">
                  {t('colonneDelai')}
                </th>
                {relance ? (
                  <th scope="col" className="py-2">
                    {t('colonneRelance')}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {groupes.map((groupe) => (
                <Ligne
                  key={groupe.id ?? 'sans'}
                  groupe={groupe}
                  sansNom={sansNom}
                  {...(relance ? { relance } : {})}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Ligne({
  groupe,
  sansNom,
  relance,
}: {
  groupe: GroupeSuivi;
  sansNom: string;
  relance?: Relance | undefined;
}): React.JSX.Element {
  const t = useTranslations('suiviCampagne');
  const nom = groupe.nom ?? sansNom;
  const deja = groupe.id !== null && relance?.dejaRelances.has(groupe.id) === true;

  return (
    <tr className="border-border border-b last:border-0">
      <th scope="row" className="py-2 pr-3 text-left font-medium">
        {nom}
      </th>
      <td className="py-2 pr-3">{groupe.attribuees}</td>
      <td className="py-2 pr-3">{groupe.rendues}</td>
      <td className="py-2 pr-3">
        {groupe.enRetard}
        {/* Un **mot** et non une couleur (`HRP-081`, `HRP-054`). */}
        {groupe.enRetard > 0 ? (
          <span className="text-destructive ml-2 font-semibold">{t('enRetardMot')}</span>
        ) : null}
      </td>
      <td className="py-2 pr-3">{delai(groupe.delaiMoyenCentiemes, t)}</td>
      {relance ? (
        <td className="py-2">
          {groupe.id === null ? (
            // Personne à relancer : on dit quoi faire à la place plutôt que
            // d'offrir un bouton sans effet (`HRP-079`, `HRP-064`).
            <span className="text-muted-foreground">{t('aReconfier')}</span>
          ) : (
            <button
              type="button"
              className="border-border rounded-md border px-3 py-2 font-medium disabled:opacity-50"
              disabled={
                !relance.possible || deja || groupe.aRendre === 0 || relance.enCours !== null
              }
              aria-label={t('relancerPour', { nom })}
              onClick={() => {
                relance.onRelancer(groupe.id as string);
              }}
            >
              {deja ? t('dejaRelance') : t('relancer')}
            </button>
          )}
        </td>
      ) : null}
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Rendu des centièmes de jour
// ---------------------------------------------------------------------------

/**
 * Le délai moyen, en jours à deux décimales.
 *
 * `null` se lit « — » et non « 0 » : aucune soumission n'est pas un délai
 * nul, et zéro ferait du manager qui n'a rien rendu le plus rapide du
 * tableau (`HRP-083`, « rien de noté n'est pas zéro »).
 */
function delai(centiemes: number | null, t: (cle: string) => string): string {
  return centiemes === null ? t('sansDelai') : formatNumber(centiemes / 100, 2);
}

/** La règle métier portée par un refus, quand le serveur en nomme une. */
function regleDe(erreur: ApiError): string | null {
  return erreur.details?.[0]?.rule ?? null;
}
