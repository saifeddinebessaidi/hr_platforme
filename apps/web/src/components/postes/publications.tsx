'use client';

import {
  PERMISSIONS,
  PLATEFORMES_SUGGEREES,
  REFUS_PUBLICATION,
  lienOffreValide,
  type PublicationExterne,
  type SuiviPublications,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';

/**
 * Suivi de publication externe — écran `POS-EXT-001` (`HRP-114`,
 * `EXI-POS-06`, `RG-POS-03`).
 *
 * Quatre décisions portent cet écran.
 *
 * **Le lien est obligatoire, et le refus se pose sous son champ** (`CA-1`,
 * `CA-2`, `TST-020`) : la validation est la **fonction du serveur**
 * (`lienOffreValide`, importée), parce que deux contrôles séparés auraient
 * fini par ne pas refuser les mêmes adresses — et c'est celui de l'écran
 * qu'on aurait cru (`HRP-082`, `HRP-107`, même engagement). Le serveur la
 * rejoue de toute façon : l'écran n'est pas le seul chemin d'écriture.
 *
 * **Publier, c'est ouvrir en externe** (`RG-POS-03`) : il n'y a pas de
 * bouton « ouvrir en externe » à côté du formulaire, parce qu'il n'y a pas
 * d'endpoint derrière. Quand le poste n'est pas publiable, le formulaire
 * n'apparaît pas et l'écran **dit pourquoi** plutôt que de se taire
 * (`HRP-069`, `HRP-070`).
 *
 * **Rien ne se clôt tout seul** (`CA-4`) : « à clôturer » est un **mot** et
 * non une couleur (`HRP-054`, `HRP-081`, `HRP-108`), il vient du serveur sur
 * une seule horloge, et il porte **deux motifs** — une échéance se prolonge,
 * un poste terminé se clôture, et les confondre proposerait une prolongation
 * sur un recrutement fini.
 *
 * **Aucun champ de candidat** (`CA-8`, `RG-POS-04`) : ni nom, ni CV, ni
 * entretien, ni compteur de candidatures — et ce n'est pas qu'on a pris soin
 * de ne pas les afficher, c'est que le contrat du serveur n'a pas de case où
 * ils entreraient.
 */
export function Publications({ demandeId }: { demandeId: string }): React.JSX.Element {
  const t = useTranslations('publications');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.POSTES_PUBLICATION_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const suivi = useRessource<SuiviPublications>(
    `/postes/demandes/${demandeId}/publications`,
    version,
  );

  if (suivi.erreur) return <p role="alert">{tErreurs(suivi.erreur)}</p>;
  if (!suivi.valeur) return <p>{t('chargement')}</p>;

  const resultat = suivi.valeur;
  const recharger = (): void => setVersion((n) => n + 1);

  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{t('offres')}</h2>
        {resultat.publications.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('aucune')}</p>
        ) : (
          <ul className="divide-border divide-y">
            {resultat.publications.map((publication) => (
              <Offre
                key={publication.id}
                demandeId={demandeId}
                publication={publication}
                peutConfigurer={peutConfigurer}
                onChange={recharger}
              />
            ))}
          </ul>
        )}
      </section>

      {peutConfigurer && resultat.publication !== 'REFUSEE' ? (
        <Formulaire
          demandeId={demandeId}
          premiere={resultat.publication === 'OUVRE'}
          onEnregistre={recharger}
        />
      ) : (
        <p className="text-muted-foreground text-sm">
          {/* Une porte fermée dit pourquoi — mais une porte qu'on ne pourra
              jamais ouvrir ne se décrit pas (`HRP-077`, `HRP-109`). */}
          {peutConfigurer
            ? t('nonPubliable', { statut: t(`statutsPoste.${resultat.statutPoste.toLowerCase()}`) })
            : t('lectureSeule')}
        </p>
      )}
    </div>
  );
}

/** Une offre, avec ses deux gestes de clôture et sa prolongation. */
function Offre({
  demandeId,
  publication,
  peutConfigurer,
  onChange,
}: {
  demandeId: string;
  publication: PublicationExterne;
  peutConfigurer: boolean;
  onChange: () => void;
}): React.JSX.Element {
  const t = useTranslations('publications');
  const tErreurs = useTranslations('erreurs');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);
  const [prolongation, setProlongation] = React.useState('');

  const appeler = (chemin: string, body: unknown): void => {
    setErreur(null);
    setEnCours(true);
    apiFetch(`/postes/demandes/${demandeId}/publications/${publication.id}/${chemin}`, {
      method: 'POST',
      body,
    })
      .then(onChange)
      .catch((cause: unknown) => {
        setErreur(
          cause instanceof ApiError ? (cause.details?.[0]?.rule ?? cause.code) : 'INTERNAL_ERROR',
        );
      })
      .finally(() => setEnCours(false));
  };

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{publication.plateforme}</span>
        <span className="text-muted-foreground text-sm">
          {t(`statuts.${publication.statut.toLowerCase()}`)}
        </span>
        {/* `CA-5` — un **mot**, pas une couleur. */}
        {publication.aCloturer !== null ? (
          <span className="text-sm font-medium">
            {t(`aCloturer.${publication.aCloturer.toLowerCase()}`)}
          </span>
        ) : null}
      </div>

      <p className="text-sm">
        <a
          className="underline"
          href={publication.lienOffre}
          target="_blank"
          rel="noreferrer noopener"
        >
          {t('voirLOffre')}
        </a>
      </p>

      <dl className="text-muted-foreground grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <div>
          <dt className="inline">{t('publieeLe')} : </dt>
          <dd className="inline">{formatDate(publication.publieeLe)}</dd>
        </div>
        <div>
          <dt className="inline">{t('clotureLePrevue')} : </dt>
          <dd className="inline">
            {publication.clotureLePrevue === null ? '—' : formatDate(publication.clotureLePrevue)}
          </dd>
        </div>
        {publication.clotureeLe === null ? null : (
          <div>
            <dt className="inline">{t('clotureeLe')} : </dt>
            <dd className="inline">{formatDate(publication.clotureeLe)}</dd>
          </div>
        )}
        <div>
          <dt className="inline">{t('enregistreePar')} : </dt>
          <dd className="inline">{publication.enregistreePar ?? '—'}</dd>
        </div>
      </dl>

      {peutConfigurer && publication.statut === 'EN_LIGNE' ? (
        <div className="flex flex-wrap items-end gap-2">
          {/* `CA-4` — deux issues nommées, et aucun défaut : « pourvu » et
              « clos » ne décrivent pas le même recrutement. */}
          <Button
            type="button"
            disabled={enCours}
            onClick={() => {
              appeler('cloturer', { issue: 'POURVUE' });
            }}
          >
            {t('cloturerPourvue')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={enCours}
            onClick={() => {
              appeler('cloturer', { issue: 'CLOSE' });
            }}
          >
            {t('cloturerClose')}
          </Button>

          <FormField id={`prolonger-${publication.id}`} label={t('prolongerJusquau')}>
            <Input
              type="date"
              value={prolongation}
              onChange={(evenement) => {
                setProlongation(evenement.target.value);
              }}
            />
          </FormField>
          <Button
            type="button"
            variant="outline"
            disabled={enCours || prolongation === ''}
            onClick={() => {
              appeler('prolonger', { clotureLePrevue: prolongation });
            }}
          >
            {t('prolonger')}
          </Button>
        </div>
      ) : null}

      {erreur === null ? null : (
        <p role="alert" className="text-destructive text-sm">
          {messageDeRefus(erreur, t, tErreurs)}
        </p>
      )}
    </li>
  );
}

/** Enregistrer une publication — et, la première fois, ouvrir le poste. */
function Formulaire({
  demandeId,
  premiere,
  onEnregistre,
}: {
  demandeId: string;
  premiere: boolean;
  onEnregistre: () => void;
}): React.JSX.Element {
  const t = useTranslations('publications');
  const tErreurs = useTranslations('erreurs');
  const [plateforme, setPlateforme] = React.useState<string>(PLATEFORMES_SUGGEREES[0]);
  const [lienOffre, setLienOffre] = React.useState('');
  const [clotureLePrevue, setClotureLePrevue] = React.useState('');
  const [justification, setJustification] = React.useState('');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [erreurLien, setErreurLien] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const envoyer = (evenement: React.FormEvent): void => {
    evenement.preventDefault();
    setErreur(null);

    // La **fonction du serveur**, pas une seconde règle (`HRP-082`).
    if (!lienOffreValide(lienOffre.trim())) {
      setErreurLien(REFUS_PUBLICATION.LIEN_INVALIDE);
      return;
    }
    setErreurLien(null);
    setEnCours(true);

    apiFetch(`/postes/demandes/${demandeId}/publications`, {
      method: 'POST',
      body: {
        plateforme: plateforme.trim(),
        lienOffre: lienOffre.trim(),
        ...(clotureLePrevue === '' ? {} : { clotureLePrevue }),
        ...(justification.trim() === '' ? {} : { justification: justification.trim() }),
      },
    })
      .then(() => {
        setLienOffre('');
        setClotureLePrevue('');
        setJustification('');
        onEnregistre();
      })
      .catch((cause: unknown) => {
        setErreur(
          cause instanceof ApiError ? (cause.details?.[0]?.rule ?? cause.code) : 'INTERNAL_ERROR',
        );
      })
      .finally(() => setEnCours(false));
  };

  return (
    <form className="space-y-4" onSubmit={envoyer}>
      <h2 className="text-lg font-semibold">{premiere ? t('publier') : t('publierAilleurs')}</h2>
      {premiere ? <p className="text-muted-foreground text-sm">{t('publierOuvre')}</p> : null}

      <FormField id="plateforme" label={t('plateforme')} hint={t('plateformeAide')} required>
        <Input
          list="plateformes-suggerees"
          maxLength={80}
          value={plateforme}
          onChange={(evenement) => {
            setPlateforme(evenement.target.value);
          }}
        />
      </FormField>
      {/* Une liste de **suggestions**, pas un menu déroulant : « autre » est
          prévu par la spécification, et un menu fermé l'aurait interdit. */}
      <datalist id="plateformes-suggerees">
        {PLATEFORMES_SUGGEREES.map((nom) => (
          <option key={nom} value={nom} />
        ))}
      </datalist>

      <FormField
        id="lienOffre"
        label={t('lienOffre')}
        hint={t('lienOffreAide')}
        error={erreurLien === null ? undefined : t('lienInvalide')}
        required
      >
        <Input
          type="url"
          inputMode="url"
          maxLength={2048}
          value={lienOffre}
          onChange={(evenement) => {
            setLienOffre(evenement.target.value);
          }}
        />
      </FormField>

      <FormField id="clotureLePrevue" label={t('clotureLePrevue')} hint={t('clotureAide')}>
        <Input
          type="date"
          value={clotureLePrevue}
          onChange={(evenement) => {
            setClotureLePrevue(evenement.target.value);
          }}
        />
      </FormField>

      {/* `HRP-113`, `CA-6` — la justification n'est exigée que si la
          politique s'y oppose, et c'est le **serveur** qui le dit : la
          proposer toujours évite de demander un texte qu'on ne lira pas. */}
      <FormField id="justification" label={t('justification')} hint={t('justificationAide')}>
        <Input
          maxLength={1000}
          value={justification}
          onChange={(evenement) => {
            setJustification(evenement.target.value);
          }}
        />
      </FormField>

      {erreur === null ? null : (
        <p role="alert" className="text-destructive text-sm">
          {messageDeRefus(erreur, t, tErreurs)}
        </p>
      )}

      <Button type="submit" disabled={enCours}>
        {t('enregistrer')}
      </Button>
    </form>
  );
}

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

/**
 * Le refus, en français.
 *
 * Traduit par son **code** et non par le message technique de l'API
 * (ADR 0002, `HRP-097`, `HRP-107`) : le serveur dit la règle, l'écran dit la
 * phrase.
 */
function messageDeRefus(regle: string, t: Traduire, tErreurs: Traduire): string {
  const connus: Record<string, string> = {
    [REFUS_PUBLICATION.LIEN_REQUIS]: 'lienRequis',
    [REFUS_PUBLICATION.LIEN_INVALIDE]: 'lienInvalide',
    [REFUS_PUBLICATION.POSTE_NON_PUBLIABLE]: 'refusNonPubliable',
    [REFUS_PUBLICATION.DEJA_CLOTUREE]: 'refusDejaCloturee',
    [REFUS_PUBLICATION.PROLONGATION_IMPOSSIBLE]: 'refusProlongation',
    'publication-externe-fenetre-interne': 'refusFenetreInterne',
  };
  const cle = connus[regle];
  return cle === undefined ? tErreurs(regle) : t(cle);
}
