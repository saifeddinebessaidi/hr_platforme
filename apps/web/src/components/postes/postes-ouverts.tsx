'use client';

import type {
  MaCandidature,
  MaCorrespondance,
  MesCandidatures,
  PosteOuvertInterne,
  PostesOuvertsInternes,
  RefusCandidature,
} from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';

/**
 * Postes ouverts en interne — écran `POS-INT-001` (`HRP-112`, `EXI-POS-05`).
 *
 * Quatre décisions portent cet écran.
 *
 * **Le score est montré à l'intéressé** (`CA-2`), avec ses compétences
 * manquantes : le lui cacher alors qu'il conditionne sa candidature serait
 * difficilement défendable, dit le ticket — et ce qui lui manque est
 * précisément ce qu'il emportera dans son plan de développement.
 *
 * **Aucun seuil ne ferme le bouton** (`CA-3`, `RG-POS-02`) : une
 * correspondance faible s'affiche et se dépasse. Le seul refus possible vient
 * du serveur, qui n'en connaît pas davantage.
 *
 * **Le préavis d'information du manager est annoncé avant la soumission**
 * (`CA-4`) et non après : il est sous le formulaire, pas dans le message de
 * confirmation — une transparence qu'on découvre après avoir cliqué n'en est
 * pas une.
 *
 * **L'écran ne calcule rien** : éligibilité, fenêtre, score et refus viennent
 * du serveur sur une seule horloge (`HRP-096`, `HRP-108`). Les rejouer ici
 * aurait fait la seconde vérité, celle qu'on lit au moment de décider.
 */
export function PostesOuverts(): React.JSX.Element {
  const t = useTranslations('postesOuverts');
  const tErreurs = useTranslations('erreurs');
  const [version, setVersion] = React.useState(0);

  const postes = useRessource<PostesOuvertsInternes>('/moi/postes', version);
  const candidatures = useRessource<MesCandidatures>('/moi/candidatures', version);

  if (postes.erreur) return <p role="alert">{tErreurs(postes.erreur)}</p>;

  const resultat = postes.valeur;

  return (
    <div className="space-y-8">
      {/* `CA-6` — mes candidatures survivent à la fermeture des postes. */}
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{t('mesCandidatures')}</h2>
        {candidatures.valeur && candidatures.valeur.candidatures.length > 0 ? (
          <ul className="divide-border divide-y">
            {candidatures.valeur.candidatures.map((candidature) => (
              <li key={candidature.id} className="py-2">
                <SuiviCandidature candidature={candidature} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{t('aucuneCandidature')}</p>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('titre')}</h2>

        {postes.chargement ? <p role="status">{t('chargement')}</p> : null}

        {resultat ? (
          <>
            {/*
              `CA-4` — le délai est dit **avant** d'ouvrir un formulaire, et
              pas seulement au moment de confirmer.
            */}
            <p className="border-border bg-muted rounded-md border px-3 py-2 text-sm" role="note">
              {t('preavisManager', { jours: resultat.politique.delaiInformationManagerJours })}
            </p>

            {resultat.postes.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t('aucunPoste')}</p>
            ) : (
              <ul className="space-y-4">
                {resultat.postes.map((poste) => (
                  <li
                    key={poste.demandeId}
                    className="border-border-soft bg-card shadow-card rounded-xl border p-4"
                  >
                    <CartePoste poste={poste} rafraichir={() => setVersion((v) => v + 1)} />
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}

/** Le détail d'un poste, atteint depuis la liste ou depuis une invitation. */
export function PosteOuvert({ posteId }: { posteId: string }): React.JSX.Element {
  const t = useTranslations('postesOuverts');
  const tErreurs = useTranslations('erreurs');
  const [version, setVersion] = React.useState(0);

  const poste = useRessource<PosteOuvertInterne>(`/moi/postes/${posteId}`, version);

  if (poste.erreur) return <p role="alert">{tErreurs(poste.erreur)}</p>;
  if (!poste.valeur) return <p role="status">{t('chargement')}</p>;

  return (
    <div className="space-y-4">
      <CartePoste poste={poste.valeur} rafraichir={() => setVersion((v) => v + 1)} detaille />
    </div>
  );
}

function CartePoste({
  poste,
  rafraichir,
  detaille = false,
}: {
  poste: PosteOuvertInterne;
  rafraichir: () => void;
  detaille?: boolean;
}): React.JSX.Element {
  const t = useTranslations('postesOuverts');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-medium">
          {detaille ? (
            poste.intitule
          ) : (
            <Link className="underline" href={`/moi/postes/${poste.demandeId}`}>
              {poste.intitule}
            </Link>
          )}
        </h3>
        {poste.departement ? (
          <span className="text-muted-foreground text-sm">{poste.departement.libelle}</span>
        ) : null}
        <span className="text-muted-foreground text-sm">
          {t(`contrats.${poste.typeContrat.toLowerCase()}`)}
        </span>
      </div>

      {/* `CA-8` — jusqu'à quand on peut postuler, dit avant d'essayer. */}
      {poste.fenetreClotureLe ? (
        <p className="text-muted-foreground text-sm">
          {poste.fenetreClose
            ? t('fenetreClose', { date: formatDate(poste.fenetreClotureLe) })
            : t('fenetreOuverte', { date: formatDate(poste.fenetreClotureLe) })}
        </p>
      ) : null}

      {detaille && poste.missions ? (
        <p className="text-sm whitespace-pre-line">{poste.missions}</p>
      ) : null}

      {/* `CA-1` — les compétences attendues, avec le niveau demandé. */}
      {poste.exigences.length > 0 ? (
        <ul className="text-sm">
          {poste.exigences.map((exigence) => (
            <li key={exigence.competenceId}>
              {t(`exigences.${exigence.exigence.toLowerCase()}`, {
                competence: exigence.libelle,
                niveau: exigence.niveauMin,
              })}
            </li>
          ))}
        </ul>
      ) : null}

      {/* `CA-2` — mon score, et ce qui me manque. */}
      {poste.correspondance ? (
        <MaCorrespondanceBloc correspondance={poste.correspondance} detaille={detaille} />
      ) : null}

      <Candidater poste={poste} rafraichir={rafraichir} />
    </div>
  );
}

/**
 * Mon score — **jamais seul** : le chiffre, sa base quand elle est réduite,
 * et les compétences manquantes, qui sont l'information actionnable
 * (`HRP-110`, `HRP-111`, même forme).
 */
function MaCorrespondanceBloc({
  correspondance,
  detaille,
}: {
  correspondance: MaCorrespondance;
  detaille: boolean;
}): React.JSX.Element {
  const t = useTranslations('postesOuverts');

  return (
    <div className="bg-muted rounded-md px-3 py-2 text-sm">
      <p className="font-medium">{t('score', { score: correspondance.scoreCentiemes / 100 })}</p>
      <p>
        {t('couverture', {
          couvertes: correspondance.competencesPresentes.length,
          manquantes: correspondance.competencesManquantes.length,
        })}
      </p>
      {correspondance.competencesManquantes.length > 0 ? (
        <p className="text-muted-foreground">
          {t('manquantes', {
            competences: correspondance.competencesManquantes
              .map((competence) => competence.libelle)
              .join(', '),
          })}
        </p>
      ) : null}
      {correspondance.redistribue ? (
        <p className="text-muted-foreground text-xs">
          {t('baseReduite', { base: correspondance.baseCentiemes / 100 })}
        </p>
      ) : null}
      {detaille ? (
        <ul className="mt-2 space-y-1">
          {correspondance.contributions.map((contribution) => (
            <li key={contribution.composante} className="flex flex-wrap gap-x-2">
              <span className="min-w-56">
                {t(`composantes.${contribution.composante.toLowerCase()}`)}
              </span>
              <span>
                {contribution.sansObjet
                  ? t('sansObjet')
                  : t('contribution', {
                      acquis: (contribution.acquisCentiemes ?? 0) / 100,
                      ponderation: contribution.ponderationCentiemes / 100,
                      apport: contribution.apportCentiemes / 100,
                    })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Le formulaire, ou la raison de son absence.
 *
 * **Le refus vient du serveur avec sa raison** (`HRP-069`, `HRP-107`) : un
 * bouton grisé muet se lit comme une panne, et une règle rejouée ici serait
 * la première lue et la seconde à décider.
 */
function Candidater({
  poste,
  rafraichir,
}: {
  poste: PosteOuvertInterne;
  rafraichir: () => void;
}): React.JSX.Element {
  const t = useTranslations('postesOuverts');
  const tErreurs = useTranslations('erreurs');
  const [motivation, setMotivation] = React.useState('');
  const [envoi, setEnvoi] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);

  if (poste.maCandidature !== null) {
    return <SuiviCandidature candidature={poste.maCandidature} />;
  }

  if (poste.refus !== null) {
    return (
      <p className="text-sm" role="note">
        {messageDeRefus(poste.refus, t)}
      </p>
    );
  }

  const envoyer = async (evenement: React.FormEvent): Promise<void> => {
    evenement.preventDefault();
    setErreur(null);
    setEnvoi(true);
    try {
      await apiFetch(`/moi/postes/${poste.demandeId}/candidature`, {
        method: 'POST',
        body: { motivation },
      });
      setMotivation('');
      rafraichir();
    } catch {
      setErreur(tErreurs('INTERNAL_ERROR'));
    } finally {
      setEnvoi(false);
    }
  };

  const champ = `motivation-${poste.demandeId}`;

  return (
    <form className="space-y-2" onSubmit={(evenement) => void envoyer(evenement)}>
      <label className="block text-sm font-medium" htmlFor={champ}>
        {t('motivation')}
      </label>
      <Textarea
        id={champ}
        className="min-h-24"
        value={motivation}
        onChange={(evenement) => setMotivation(evenement.target.value)}
        aria-describedby={`${champ}-preavis`}
        required
      />
      {/* `CA-4` — répété là où on décide, pas seulement en tête d'écran. */}
      <p id={`${champ}-preavis`} className="text-muted-foreground text-xs">
        {t('preavisChamp')}
      </p>
      <Button type="submit" disabled={envoi || motivation.trim().length < 20}>
        {t('postuler')}
      </Button>
      {erreur ? (
        <p role="alert" className="text-sm">
          {erreur}
        </p>
      ) : null}
    </form>
  );
}

/** `CA-6` — où en est ma candidature, et quand mon manager l'apprend. */
function SuiviCandidature({ candidature }: { candidature: MaCandidature }): React.JSX.Element {
  const t = useTranslations('postesOuverts');

  return (
    <div className="space-y-1 text-sm">
      <p>
        <Link className="underline" href={`/moi/postes/${candidature.demandeId}`}>
          {candidature.intitule}
        </Link>
        {' — '}
        {t(`statuts.${candidature.statut.toLowerCase()}`)}
      </p>
      <p className="text-muted-foreground">
        {t('soumiseLe', { date: formatDate(candidature.soumiseLe) })}
        {candidature.scoreCentiemes === null
          ? ''
          : ` · ${t('scoreFige', { score: candidature.scoreCentiemes / 100 })}`}
      </p>
      <p className="text-muted-foreground">
        {candidature.managerInforme
          ? t('managerInforme')
          : t('managerInformeLe', { date: formatDate(candidature.managerInformeLe) })}
      </p>
    </div>
  );
}

/**
 * Le refus, traduit par son **code** et non par le message technique
 * (ADR 0002, `HRP-097`, `HRP-107`).
 */
function messageDeRefus(
  refus: RefusCandidature,
  t: ReturnType<typeof useTranslations<'postesOuverts'>>,
): string {
  const params = refus.params ?? {};
  const cloture = typeof params['clotureLe'] === 'string' ? params['clotureLe'] : null;
  const eligibleLe = typeof params['eligibleLe'] === 'string' ? params['eligibleLe'] : null;

  if (refus.regle === 'candidature-fenetre-close') {
    return t('refus.fenetreClose', { date: cloture === null ? '' : formatDate(cloture) });
  }
  if (refus.regle === 'candidature-poste-non-ouvert') return t('refus.posteFerme');
  if (refus.regle === 'candidature-deja-deposee') return t('refus.dejaCandidat');

  return eligibleLe === null
    ? t('refus.nonEligible')
    : t('refus.nonEligibleLe', { date: formatDate(eligibleLe) });
}
