'use client';

import {
  EXIGENCES_COMPETENCE,
  PERMISSIONS,
  type CompetenceFiche,
  type ExigenceCompetence,
  type ModelePosteFiche,
  type ModelePosteLigne,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api';

/**
 * Catalogue de fiches de poste — écran `POS-TPL-001` (`HRP-109`,
 * `EXI-POS-02`).
 *
 * Quatre décisions le structurent.
 *
 * **La lecture seule a trois causes, un seul rendu et trois messages**
 * (`CA-7`, `HRP-070`, `HRP-077`, `HRP-082`, même arbitrage) : un modèle
 * publié propose « nouvelle version », un modèle archivé ne propose rien, et
 * un droit manquant ne propose rien non plus — mais pour une autre raison, et
 * dire qu'une porte existe quand on ne peut pas l'ouvrir n'aiderait personne.
 * Le **motif vient du serveur** (`motifLectureSeule`) plutôt que d'être
 * rejoué ici : une règle rejouée à l'écran serait la première lue et la
 * seconde à décider (`HRP-070`).
 *
 * **Les compétences se saisissent depuis le référentiel** (`CA-6`) : une
 * liste déroulante alimentée par `/competences`, jamais un champ de texte
 * libre. C'est la condition pour que `HRP-110` trouve quelqu'un — sans
 * vocabulaire commun, « JS » et « JavaScript » sont deux compétences
 * (`HRP-105`).
 *
 * **L'usage est affiché avant d'agir** (`CA-5`) : combien de recrutements
 * cette fiche a servis et en combien de temps. Un catalogue qu'on tient sans
 * savoir ce qu'il produit se remplit de fiches que personne n'ouvre.
 *
 * **Les versions précédentes sont atteignables** (`CA-2`) et non seulement
 * conservées : « restent consultables » n'est pas un effet de bord du fait
 * qu'on ne les supprime pas, c'est un écran.
 */
export function CatalogueFichesPoste(): React.JSX.Element {
  const t = useTranslations('fichesPoste');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.POSTES_MODELE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const [toutesVersions, setToutesVersions] = React.useState(false);
  const fiches = useListe<ModelePosteLigne>(
    `/postes/modeles${toutesVersions ? '?toutesVersions=true' : ''}`,
    version,
  );
  const [choisie, setChoisie] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);

  const recharger = React.useCallback(() => {
    setVersion((precedente) => precedente + 1);
  }, []);

  if (fiches.chargement) return <p role="status">{t('chargement')}</p>;
  if (fiches.erreur) return <p role="alert">{tErreurs(fiches.erreur)}</p>;

  const courante = fiches.items.find((fiche) => fiche.id === choisie) ?? fiches.items[0] ?? null;

  return (
    <div className="space-y-6">
      {message ? (
        <p role="status" className="text-sm font-medium">
          {message}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {fiches.items.map((fiche) => (
          <Button
            key={fiche.id}
            variant={fiche.id === courante?.id ? 'default' : 'outline'}
            onClick={() => setChoisie(fiche.id)}
          >
            {fiche.intitule} — {t(`statuts.${fiche.statut.toLowerCase()}`)}
            {toutesVersions ? ` (${t('version', { version: fiche.version })})` : ''}
          </Button>
        ))}

        {/* `CA-2` — les versions précédentes sont atteignables, pas seulement
            conservées. Hors de cette bascule, la liste ne montre que la
            dernière de chaque lignée : sept versions dans un choix de
            création reviendraient à demander laquelle est la bonne. */}
        <Button variant="ghost" onClick={() => setToutesVersions((ouvert) => !ouvert)}>
          {toutesVersions ? t('dernieresVersions') : t('toutesVersions')}
        </Button>

        {peutConfigurer ? (
          <Button
            variant="secondary"
            onClick={() => {
              void creer(t, tErreurs, setMessage, recharger);
            }}
          >
            {t('nouvelle')}
          </Button>
        ) : null}
      </div>

      {courante === null ? (
        <p className="text-muted-foreground text-sm">{t('aucune')}</p>
      ) : (
        <Fiche
          key={`${courante.id}#${String(version)}`}
          id={courante.id}
          peutConfigurer={peutConfigurer}
          recharger={recharger}
          annoncer={setMessage}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Une fiche
// ---------------------------------------------------------------------------

function Fiche({
  id,
  peutConfigurer,
  recharger,
  annoncer,
}: {
  id: string;
  peutConfigurer: boolean;
  recharger: () => void;
  annoncer: (message: string | null) => void;
}): React.JSX.Element {
  const t = useTranslations('fichesPoste');
  const tErreurs = useTranslations('erreurs');

  const chargee = useRessource<ModelePosteFiche>(`/postes/modeles/${id}`, 0);
  // `CA-6` — le référentiel, et rien d'autre : le catalogue des compétences
  // est la seule source de saisie (`HRP-105`).
  const referentiel = useListe<CompetenceFiche>('/competences', 0);

  if (chargee.chargement) return <p role="status">{t('chargement')}</p>;
  if (chargee.erreur) return <p role="alert">{tErreurs(chargee.erreur)}</p>;
  if (chargee.valeur === undefined) return <p role="alert">{tErreurs('NOT_FOUND')}</p>;

  return (
    <Formulaire
      fiche={chargee.valeur}
      referentiel={referentiel.items}
      peutConfigurer={peutConfigurer}
      recharger={recharger}
      annoncer={annoncer}
    />
  );
}

function Formulaire({
  fiche,
  referentiel,
  peutConfigurer,
  recharger,
  annoncer,
}: {
  fiche: ModelePosteFiche;
  referentiel: readonly CompetenceFiche[];
  peutConfigurer: boolean;
  recharger: () => void;
  annoncer: (message: string | null) => void;
}): React.JSX.Element {
  const t = useTranslations('fichesPoste');
  const tErreurs = useTranslations('erreurs');

  /*
   * `CA-7` — le motif vient du serveur, et il décide du rendu **et** du
   * message. Trois causes, un seul rendu : les champs se ferment de la même
   * façon, seule la phrase diffère.
   */
  const lectureSeule = !fiche.modifiable;
  const explication =
    fiche.motifLectureSeule === null
      ? null
      : t(`lectureSeule.${fiche.motifLectureSeule.toLowerCase()}`);

  const [intitule, setIntitule] = React.useState(fiche.intitule);
  const [missions, setMissions] = React.useState(fiche.missions ?? '');
  const [experience, setExperience] = React.useState(
    fiche.experienceMinAnnees === null ? '' : String(fiche.experienceMinAnnees),
  );
  const [competences, setCompetences] = React.useState(
    fiche.competences.map((exigence) => ({
      competenceId: exigence.competenceId,
      exigence: exigence.exigence,
      niveauMin: exigence.niveauMin,
    })),
  );
  const [erreur, setErreur] = React.useState<string | null>(null);

  const corps = {
    intitule,
    missions: missions.trim() === '' ? null : missions,
    experienceMinAnnees: experience.trim() === '' ? null : Number(experience),
    gradeId: fiche.grade?.id ?? null,
    competences,
  };

  const agir = async (appel: () => Promise<unknown>, succes: string): Promise<void> => {
    setErreur(null);
    annoncer(null);
    try {
      await appel();
      annoncer(succes);
      recharger();
    } catch (cause) {
      setErreur(traduire(cause, t, tErreurs));
    }
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {fiche.intitule} — {t('version', { version: fiche.version })}
        </h2>
        <span className="text-muted-foreground text-sm">
          {t(`statuts.${fiche.statut.toLowerCase()}`)}
        </span>
      </header>

      {/* `CA-5` — l'usage, avant d'agir. « Rien de pourvu n'est pas zéro » :
          sans recrutement abouti le délai s'affiche « — » plutôt que 0, qui
          ferait de la fiche dont personne n'a rien tiré la plus rapide. */}
      <p className="text-muted-foreground text-sm">
        {t('usage', {
          demandes: fiche.usage.demandesCount,
          pourvues: fiche.usage.pourvuesCount,
        })}
        {' — '}
        {fiche.usage.delaiMoyenCentiemesDeJour === null
          ? t('delaiInconnu')
          : t('delaiMoyen', {
              jours: (fiche.usage.delaiMoyenCentiemesDeJour / 100).toFixed(1),
            })}
      </p>

      {explication ? (
        <p className="text-muted-foreground border-border rounded-md border px-3 py-2 text-sm">
          {explication}
        </p>
      ) : null}

      {erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur}
        </p>
      ) : null}

      <FormField id="fiche-intitule" label={t('champs.intitule')} required>
        <Input
          value={intitule}
          readOnly={lectureSeule}
          onChange={(evenement) => setIntitule(evenement.target.value)}
        />
      </FormField>

      <FormField id="fiche-missions" label={t('champs.missions')} hint={t('aides.missions')}>
        <textarea
          className="border-input bg-background min-h-32 w-full rounded-md border px-3 py-2 text-sm"
          value={missions}
          readOnly={lectureSeule}
          onChange={(evenement) => setMissions(evenement.target.value)}
        />
      </FormField>

      <FormField id="fiche-experience" label={t('champs.experience')}>
        <Input
          type="number"
          min={0}
          max={50}
          value={experience}
          readOnly={lectureSeule}
          onChange={(evenement) => setExperience(evenement.target.value)}
        />
      </FormField>

      <Competences
        competences={competences}
        referentiel={referentiel}
        exigencesFiche={fiche.competences}
        lectureSeule={lectureSeule}
        changer={setCompetences}
      />

      <div className="flex flex-wrap gap-2">
        {lectureSeule ? null : (
          <>
            <Button
              onClick={() =>
                void agir(
                  () => apiFetch(`/postes/modeles/${fiche.id}`, { method: 'PATCH', body: corps }),
                  t('enregistree'),
                )
              }
            >
              {t('enregistrer')}
            </Button>

            <Button
              variant="secondary"
              onClick={() =>
                void agir(
                  () => apiFetch(`/postes/modeles/${fiche.id}/publier`, { method: 'POST' }),
                  t('publiee'),
                )
              }
            >
              {t('publier')}
            </Button>
          </>
        )}

        {/* `CA-2` — la seule issue d'une fiche publiée : on ne la réécrit
            pas, on en tire une version. Le refus du serveur le dit aussi. */}
        {peutConfigurer && fiche.statut === 'PUBLIE' ? (
          <Button
            variant="secondary"
            onClick={() =>
              void agir(
                () => apiFetch(`/postes/modeles/${fiche.id}/versions`, { method: 'POST' }),
                t('versionnee'),
              )
            }
          >
            {t('nouvelleVersion')}
          </Button>
        ) : null}

        {/* `CA-3` — une lignée neuve, indépendante et modifiable. */}
        {peutConfigurer ? (
          <Button
            variant="ghost"
            onClick={() =>
              void agir(
                () =>
                  apiFetch(`/postes/modeles/${fiche.id}/dupliquer`, {
                    method: 'POST',
                    body: { intitule: t('copie', { intitule: fiche.intitule }) },
                  }),
                t('dupliquee'),
              )
            }
          >
            {t('dupliquer')}
          </Button>
        ) : null}

        {/* `CA-4` — archiver, jamais supprimer : les demandes nées de cette
            fiche restent inchangées, elles avaient copié. */}
        {peutConfigurer && fiche.statut !== 'ARCHIVE' ? (
          <Button
            variant="ghost"
            onClick={() =>
              void agir(
                () => apiFetch(`/postes/modeles/${fiche.id}/archiver`, { method: 'POST' }),
                t('archivee'),
              )
            }
          >
            {t('archiver')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// CA-6 — les compétences viennent du référentiel
// ---------------------------------------------------------------------------

interface ExigenceSaisie {
  competenceId: string;
  exigence: ExigenceCompetence;
  niveauMin: number;
}

function Competences({
  competences,
  referentiel,
  exigencesFiche,
  lectureSeule,
  changer,
}: {
  competences: readonly ExigenceSaisie[];
  referentiel: readonly CompetenceFiche[];
  exigencesFiche: ModelePosteFiche['competences'];
  lectureSeule: boolean;
  changer: (competences: ExigenceSaisie[]) => void;
}): React.JSX.Element {
  const t = useTranslations('fichesPoste');

  /*
   * Une compétence **archivée depuis** reste affichée, marquée (`HRP-105`).
   * La filtrer réécrirait le passé : le lecteur chercherait une ligne qu'il
   * se souvient d'avoir saisie. Elle ne se propose plus à l'ajout, en
   * revanche — le serveur la refuserait.
   */
  const libelles = new Map(exigencesFiche.map((exigence) => [exigence.competenceId, exigence]));
  const disponibles = referentiel.filter(
    (competence) =>
      !competence.archivee &&
      !competences.some((exigence) => exigence.competenceId === competence.id),
  );

  return (
    <fieldset className="border-border space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-semibold">{t('competences')}</legend>

      {competences.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucuneCompetence')}</p>
      ) : (
        <ul className="space-y-2">
          {competences.map((exigence, index) => {
            const connue = libelles.get(exigence.competenceId);
            const depuisReferentiel = referentiel.find(
              (competence) => competence.id === exigence.competenceId,
            );

            return (
              <li
                key={exigence.competenceId}
                className="flex flex-wrap items-end gap-3 sm:flex-nowrap"
              >
                <span className="min-w-40 flex-1 text-sm">
                  {connue?.libelle ?? depuisReferentiel?.libelle ?? exigence.competenceId}
                  {connue?.competenceArchivee === true ? ` — ${t('competenceArchivee')}` : ''}
                </span>

                <FormField
                  id={`exigence-${exigence.competenceId}`}
                  label={t('champs.exigence')}
                  className="min-w-40"
                >
                  <select
                    className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                    value={exigence.exigence}
                    disabled={lectureSeule}
                    onChange={(evenement) =>
                      changer(
                        remplacer(competences, index, {
                          ...exigence,
                          exigence: evenement.target.value as ExigenceCompetence,
                        }),
                      )
                    }
                  >
                    {EXIGENCES_COMPETENCE.map((valeur) => (
                      <option key={valeur} value={valeur}>
                        {t(`exigences.${valeur.toLowerCase()}`)}
                      </option>
                    ))}
                  </select>
                </FormField>

                <FormField
                  id={`niveau-${exigence.competenceId}`}
                  label={t('champs.niveauMin')}
                  className="min-w-28"
                >
                  <Input
                    type="number"
                    min={1}
                    value={String(exigence.niveauMin)}
                    readOnly={lectureSeule}
                    onChange={(evenement) =>
                      changer(
                        remplacer(competences, index, {
                          ...exigence,
                          niveauMin: Number(evenement.target.value),
                        }),
                      )
                    }
                  />
                </FormField>

                {lectureSeule ? null : (
                  <Button
                    variant="ghost"
                    onClick={() => changer(competences.filter((_, rang) => rang !== index))}
                  >
                    {t('retirer')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {lectureSeule ? null : (
        <FormField id="ajouter-competence" label={t('champs.ajouter')}>
          <select
            className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
            value=""
            onChange={(evenement) => {
              const choisie = evenement.target.value;
              if (choisie === '') return;
              changer([
                ...competences,
                { competenceId: choisie, exigence: 'REQUISE', niveauMin: 1 },
              ]);
            }}
          >
            <option value="">{t('choisirCompetence')}</option>
            {disponibles.map((competence) => (
              <option key={competence.id} value={competence.id}>
                {competence.libelle}
              </option>
            ))}
          </select>
        </FormField>
      )}
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Interne
// ---------------------------------------------------------------------------

function remplacer(
  competences: readonly ExigenceSaisie[],
  index: number,
  valeur: ExigenceSaisie,
): ExigenceSaisie[] {
  return competences.map((exigence, rang) => (rang === index ? valeur : exigence));
}

async function creer(
  t: (cle: string, params?: Record<string, string | number>) => string,
  tErreurs: (cle: string) => string,
  annoncer: (message: string | null) => void,
  recharger: () => void,
): Promise<void> {
  try {
    await apiFetch('/postes/modeles', {
      method: 'POST',
      body: { intitule: t('nouvelleIntitule'), competences: [] },
    });
    annoncer(t('creee'));
    recharger();
  } catch (cause) {
    annoncer(traduire(cause, t, tErreurs));
  }
}

/**
 * Traduit un refus par son **code**, jamais par le message technique
 * (`HRP-007`, `HRP-097`).
 *
 * Les paramètres voyagent ensemble : `next-intl` ignore ceux que la phrase ne
 * cite pas, et un aiguillage par règle aurait fait oublier le quatrième le
 * jour où il s'ajoute (`HRP-080`).
 */
function traduire(
  cause: unknown,
  t: (cle: string, params?: Record<string, string | number>) => string,
  tErreurs: (cle: string) => string,
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const detail = cause.details?.[0];
  if (!detail?.rule) return tErreurs(cause.code);

  const params = detail.params as
    { statut?: string; competences?: string; maximum?: number } | undefined;

  return t(`erreurs.${detail.rule}`, {
    statut: params?.statut === undefined ? '' : t(`statuts.${params.statut.toLowerCase()}`),
    competences: params?.competences ?? '',
    maximum: params?.maximum ?? '',
  });
}
