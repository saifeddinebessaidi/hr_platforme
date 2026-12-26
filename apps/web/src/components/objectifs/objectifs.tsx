'use client';

import {
  CRITERE_REUSSITE_MIN,
  ISSUES_OBJECTIF,
  PERMISSIONS,
  REFUS_OBJECTIF,
  type CompetenceFiche,
  type IssueObjectif,
  type JalonObjectif,
  type Objectif,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { SelecteurNiveau } from '@/components/common/selecteur-niveau';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

/**
 * Objectifs et plans de développement (HRP-126, `EXI-PER-10`).
 *
 * **L'écran ne décide d'aucun geste** : `actions` vient du serveur avec
 * l'objectif (`HRP-069`), et le retard d'un jalon (`echu`) aussi, sur une
 * seule horloge (`HRP-046`). Il est dit **par un mot** et non par une
 * couleur (`HRP-054`, `HRP-081`).
 */

function messageDeRefus(cause: unknown, t: Traduire): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  const regle = cause.details?.[0]?.rule ?? cause.code;
  switch (regle) {
    case REFUS_OBJECTIF.CLOS:
    case REFUS_OBJECTIF.JALON_SUR_CLOS:
      return t('refus.clos');
    case REFUS_OBJECTIF.PROPRE:
      return t('refus.propre');
    case REFUS_OBJECTIF.ENTRETIEN_ETRANGER:
      return t('refus.entretienEtranger');
    case REFUS_OBJECTIF.COMPETENCE_ARCHIVEE:
      return t('refus.competenceArchivee');
    case REFUS_OBJECTIF.AUCUNE_PROPOSITION:
      return t('refus.aucuneProposition');
    case REFUS_OBJECTIF.MISE_A_JOUR_VIDE:
      return t('refus.miseAJourVide');
    default:
      return t('refus.inattendu');
  }
}

// ---------------------------------------------------------------------------
// Onglet de la fiche et écran « Mes objectifs »
// ---------------------------------------------------------------------------

export function ObjectifsEmploye({ employeId }: { employeId: string }): React.JSX.Element {
  return <ListeObjectifs chemin={`/employes/${employeId}/objectifs`} creationPour={employeId} />;
}

export function MesObjectifsEcran(): React.JSX.Element {
  return <ListeObjectifs chemin="/moi/objectifs" creationPour={null} />;
}

function ListeObjectifs({
  chemin,
  creationPour,
}: {
  chemin: string;
  creationPour: string | null;
}): React.JSX.Element {
  const t = useTranslations('objectifs');
  const peutCreer = usePermissions().has(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER);
  const [objectifs, setObjectifs] = React.useState<readonly Objectif[] | null>(null);
  const [erreur, setErreur] = React.useState(false);
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    let vivant = true;
    apiFetch<Objectif[]>(chemin)
      .then((recu) => {
        if (vivant) {
          setObjectifs(recu);
          setErreur(false);
        }
      })
      .catch(() => {
        if (vivant) setErreur(true);
      });
    return () => {
      vivant = false;
    };
  }, [chemin, version]);

  const recharger = (): void => setVersion((v) => v + 1);
  const remplacer = (objectif: Objectif): void =>
    setObjectifs((liste) => liste?.map((o) => (o.id === objectif.id ? objectif : o)) ?? null);

  if (erreur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('chargementEchoue')}
      </p>
    );
  }
  if (objectifs === null) return <p className="text-muted-foreground text-sm">{t('chargement')}</p>;

  return (
    <div className="space-y-6">
      {/* Le formulaire ne s'offre que sur le dossier d'autrui : on ne fixe
          pas sa propre cible (`objectif-propre-cible`), et le serveur le
          refuse de toute façon. */}
      {creationPour !== null && peutCreer ? (
        <CreationObjectif employeId={creationPour} onCree={recharger} />
      ) : null}
      {objectifs.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucun')}</p>
      ) : (
        <ul className="space-y-4">
          {objectifs.map((objectif) => (
            <li key={objectif.id}>
              <CarteObjectif objectif={objectif} onChange={remplacer} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// CA-6 — lecture seule, sur l'écran d'évaluation
// ---------------------------------------------------------------------------

/**
 * Les objectifs de la période évaluée, **en lecture seule** : l'évaluateur
 * les lit à côté de la grille, ils n'entrent pas dans le score (hors
 * périmètre). Un échec ne ferme pas l'écran de saisie (`HRP-069`).
 */
export function ObjectifsDeLaPeriode({
  evaluationId,
}: {
  evaluationId: string;
}): React.JSX.Element | null {
  const t = useTranslations('objectifs');
  const [objectifs, setObjectifs] = React.useState<readonly Objectif[] | null>(null);
  const [erreur, setErreur] = React.useState(false);

  React.useEffect(() => {
    let vivant = true;
    apiFetch<Objectif[]>(`/performance/evaluations/${evaluationId}/objectifs`)
      .then((recu) => {
        if (vivant) setObjectifs(recu);
      })
      .catch(() => {
        if (vivant) setErreur(true);
      });
    return () => {
      vivant = false;
    };
  }, [evaluationId]);

  if (erreur) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t('periode.indisponible')}
      </p>
    );
  }
  if (objectifs === null) return null;

  return (
    <section aria-labelledby="objectifs-periode" className="space-y-3">
      <h2 id="objectifs-periode" className="text-lg font-semibold">
        {t('periode.titre')}
      </h2>
      <p className="text-muted-foreground text-sm">{t('periode.mention')}</p>
      {objectifs.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('periode.aucun')}</p>
      ) : (
        <ul className="space-y-3">
          {objectifs.map((objectif) => (
            <li key={objectif.id}>
              <CarteObjectif objectif={objectif} lectureSeule />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Une carte
// ---------------------------------------------------------------------------

function CarteObjectif({
  objectif,
  onChange,
  lectureSeule = false,
}: {
  objectif: Objectif;
  onChange?: (objectif: Objectif) => void;
  lectureSeule?: boolean;
}): React.JSX.Element {
  const t = useTranslations('objectifs');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [envoi, setEnvoi] = React.useState(false);
  const actions = lectureSeule
    ? { modifier: false, mettreAJour: false, cloturer: false, confirmerCompetence: false }
    : objectif.actions;

  const agir = async (
    chemin: string,
    body?: object,
    methode: 'POST' | 'PATCH' = 'POST',
  ): Promise<boolean> => {
    setEnvoi(true);
    setRefus(null);
    try {
      const recu = await apiFetch<Objectif>(chemin, {
        method: methode,
        ...(body ? { body } : {}),
      });
      onChange?.(recu);
      return true;
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
      return false;
    } finally {
      setEnvoi(false);
    }
  };

  const titreId = `objectif-${objectif.id}`;

  return (
    <article
      aria-labelledby={titreId}
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
    >
      <header className="space-y-1">
        <h3 id={titreId} className="font-semibold">
          {objectif.intitule}
        </h3>
        <p className="text-sm">
          {t(`statuts.${objectif.statut.toLowerCase()}`)} —{' '}
          {t('echeance', { date: formatDate(objectif.echeance) })}
          {objectif.ponderation === null ? null : (
            <> — {t('ponderation', { valeur: objectif.ponderation / 100 })}</>
          )}
        </p>
        <p className="text-muted-foreground text-sm">
          {t('fixePar', { nom: objectif.fixeParNom, date: formatDate(objectif.fixeLe) })}
        </p>
      </header>

      {objectif.description ? (
        <p className="text-sm whitespace-pre-line">{objectif.description}</p>
      ) : null}

      <div className="text-sm">
        <p className="font-medium">{t('critere')}</p>
        <p className="whitespace-pre-line">{objectif.critereReussite}</p>
      </div>

      {/* L'avancement est **dit par un nombre** ; la barre n'est qu'un repère
          visuel, `aria-hidden` (`HRP-054`, `HRP-094`). */}
      <div className="space-y-1">
        <p className="text-sm">
          {objectif.avancement === null
            ? t('avancementInconnu')
            : t('avancement', { valeur: objectif.avancement })}
        </p>
        <div aria-hidden className="bg-muted h-2 w-full rounded">
          <div
            className="bg-primary h-2 rounded"
            style={{ width: `${objectif.avancement ?? 0}%` }}
          />
        </div>
      </div>

      {objectif.competenceVisee ? (
        <BlocCompetence
          objectif={objectif}
          peutDecider={actions.confirmerCompetence}
          envoi={envoi}
          onDecider={(decision) =>
            void agir(
              `/objectifs/${objectif.id}/competence/${decision === 'CONFIRMEE' ? 'confirmer' : 'ecarter'}`,
            )
          }
        />
      ) : null}

      <Jalons
        jalons={objectif.jalons}
        peutCocher={actions.mettreAJour}
        envoi={envoi}
        onStatut={(jalon, statut) =>
          void agir(`/objectifs/${objectif.id}/jalons/${jalon.id}/statut`, { statut })
        }
      />

      {actions.modifier ? (
        <AjoutJalon
          envoi={envoi}
          onAjouter={(corps) => agir(`/objectifs/${objectif.id}/jalons`, corps)}
        />
      ) : null}

      {actions.modifier ? (
        <EditionCritere
          objectif={objectif}
          envoi={envoi}
          onEnregistrer={(corps) => agir(`/objectifs/${objectif.id}`, corps, 'PATCH')}
        />
      ) : null}

      {actions.mettreAJour ? (
        <MiseAJour
          envoi={envoi}
          onEnvoyer={(corps) => agir(`/objectifs/${objectif.id}/mises-a-jour`, corps)}
        />
      ) : null}

      {actions.cloturer ? (
        <Cloture
          envoi={envoi}
          onCloturer={(corps) => agir(`/objectifs/${objectif.id}/cloturer`, corps)}
        />
      ) : null}

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}

      {objectif.misesAJour.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">
            {t('historique', { nombre: objectif.misesAJour.length })}
          </summary>
          <ol className="mt-2 space-y-2">
            {objectif.misesAJour.map((maj) => (
              <li key={maj.id} className="text-sm">
                <p className="text-muted-foreground">
                  {t('majPar', { nom: maj.auteurNom, date: formatDateTime(maj.le) })}
                </p>
                {maj.avancement === null ? null : (
                  <p>{t('avancement', { valeur: maj.avancement })}</p>
                )}
                {maj.commentaire ? <p className="whitespace-pre-line">{maj.commentaire}</p> : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </article>
  );
}

function BlocCompetence({
  objectif,
  peutDecider,
  envoi,
  onDecider,
}: {
  objectif: Objectif;
  peutDecider: boolean;
  envoi: boolean;
  onDecider: (decision: 'CONFIRMEE' | 'ECARTEE') => void;
}): React.JSX.Element | null {
  const t = useTranslations('objectifs');
  const visee = objectif.competenceVisee;
  if (visee === null) return null;
  return (
    <div className="bg-muted space-y-2 rounded-md p-3 text-sm">
      <p>{t('competence.visee', { libelle: visee.libelle, niveau: visee.niveau })}</p>
      {visee.proposition === null ? null : (
        <p role="status">{t(`competence.${visee.proposition.toLowerCase()}`)}</p>
      )}
      {peutDecider && visee.proposition === 'PROPOSEE' ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={envoi} onClick={() => onDecider('CONFIRMEE')}>
            {t('competence.confirmer')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={envoi}
            onClick={() => onDecider('ECARTEE')}
          >
            {t('competence.ecarter')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Jalons({
  jalons,
  peutCocher,
  envoi,
  onStatut,
}: {
  jalons: readonly JalonObjectif[];
  peutCocher: boolean;
  envoi: boolean;
  onStatut: (jalon: JalonObjectif, statut: 'A_FAIRE' | 'ATTEINT' | 'NON_ATTEINT') => void;
}): React.JSX.Element | null {
  const t = useTranslations('objectifs');
  if (jalons.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{t('jalons.titre')}</p>
      <ul className="space-y-1">
        {jalons.map((jalon) => (
          <li key={jalon.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span>{jalon.libelle}</span>
            <span className="text-muted-foreground">{formatDate(jalon.echeance)}</span>
            <span>{t(`jalons.statuts.${jalon.statut.toLowerCase()}`)}</span>
            {jalon.echu ? <span className="font-semibold">{t('jalons.echu')}</span> : null}
            {peutCocher && jalon.statut === 'A_FAIRE' ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={envoi}
                  onClick={() => onStatut(jalon, 'ATTEINT')}
                >
                  {t('jalons.marquerAtteint')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={envoi}
                  onClick={() => onStatut(jalon, 'NON_ATTEINT')}
                >
                  {t('jalons.marquerNonAtteint')}
                </Button>
              </>
            ) : null}
            {peutCocher && jalon.statut !== 'A_FAIRE' ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={envoi}
                onClick={() => onStatut(jalon, 'A_FAIRE')}
              >
                {t('jalons.rouvrir')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AjoutJalon({
  envoi,
  onAjouter,
}: {
  envoi: boolean;
  onAjouter: (corps: { libelle: string; echeance: string }) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('objectifs');
  const [libelle, setLibelle] = React.useState('');
  const [echeance, setEcheance] = React.useState('');
  const id = React.useId();
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void onAjouter({ libelle: libelle.trim(), echeance }).then((ok) => {
          if (ok) {
            setLibelle('');
            setEcheance('');
          }
        });
      }}
    >
      <label className="space-y-1 text-sm" htmlFor={`${id}-libelle`}>
        <span className="block">{t('jalons.libelle')}</span>
        <Input
          id={`${id}-libelle`}
          value={libelle}
          onChange={(e) => setLibelle(e.target.value)}
          required
        />
      </label>
      <label className="space-y-1 text-sm" htmlFor={`${id}-echeance`}>
        <span className="block">{t('jalons.echeance')}</span>
        <Input
          id={`${id}-echeance`}
          type="date"
          value={echeance}
          onChange={(e) => setEcheance(e.target.value)}
          required
        />
      </label>
      <Button
        type="submit"
        variant="outline"
        disabled={envoi || libelle.trim() === '' || echeance === ''}
      >
        {t('jalons.ajouter')}
      </Button>
    </form>
  );
}

/** `CA-8` — avant clôture seulement ; la réécriture du critère est consignée au serveur. */
function EditionCritere({
  objectif,
  envoi,
  onEnregistrer,
}: {
  objectif: Objectif;
  envoi: boolean;
  onEnregistrer: (corps: { critereReussite: string; echeance: string }) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('objectifs');
  const [ouvert, setOuvert] = React.useState(false);
  const [critere, setCritere] = React.useState(objectif.critereReussite);
  const [echeance, setEcheance] = React.useState(objectif.echeance);
  const id = React.useId();
  if (!ouvert) {
    return (
      <Button type="button" variant="ghost" size="sm" onClick={() => setOuvert(true)}>
        {t('modifier')}
      </Button>
    );
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void onEnregistrer({ critereReussite: critere.trim(), echeance }).then((ok) => {
          if (ok) setOuvert(false);
        });
      }}
    >
      <label className="block space-y-1 text-sm" htmlFor={`${id}-critere`}>
        <span className="block">{t('critere')}</span>
        <Textarea
          id={`${id}-critere`}
          value={critere}
          onChange={(e) => setCritere(e.target.value)}
          aria-describedby={`${id}-mention`}
        />
      </label>
      <p id={`${id}-mention`} className="text-muted-foreground text-xs">
        {t('critereTrace')}
      </p>
      <label className="block space-y-1 text-sm" htmlFor={`${id}-echeance`}>
        <span className="block">{t('champEcheance')}</span>
        <Input
          id={`${id}-echeance`}
          type="date"
          value={echeance}
          onChange={(e) => setEcheance(e.target.value)}
        />
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={envoi || critere.trim().length < CRITERE_REUSSITE_MIN}>
          {t('enregistrer')}
        </Button>
        <Button type="button" variant="outline" onClick={() => setOuvert(false)}>
          {t('annuler')}
        </Button>
      </div>
    </form>
  );
}

/** `CA-3` — avancement et commentaire, datés et signés par le serveur. */
function MiseAJour({
  envoi,
  onEnvoyer,
}: {
  envoi: boolean;
  onEnvoyer: (corps: { avancement?: number; commentaire?: string }) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('objectifs');
  const [avancement, setAvancement] = React.useState('');
  const [commentaire, setCommentaire] = React.useState('');
  const id = React.useId();
  const valeur = avancement === '' ? undefined : Number(avancement);
  const vide = valeur === undefined && commentaire.trim() === '';
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const corps: { avancement?: number; commentaire?: string } = {};
        if (valeur !== undefined) corps.avancement = valeur;
        if (commentaire.trim() !== '') corps.commentaire = commentaire.trim();
        void onEnvoyer(corps).then((ok) => {
          if (ok) {
            setAvancement('');
            setCommentaire('');
          }
        });
      }}
    >
      <p className="text-sm font-medium">{t('maj.titre')}</p>
      <label className="block space-y-1 text-sm" htmlFor={`${id}-avancement`}>
        <span className="block">{t('maj.avancement')}</span>
        <Select
          id={`${id}-avancement`}
          value={avancement}
          onChange={(e) => setAvancement(e.target.value)}
        >
          <option value="">{t('maj.inchange')}</option>
          {PALIERS_AVANCEMENT.map((palier) => (
            <option key={palier} value={palier}>
              {t('maj.palier', { palier })}
            </option>
          ))}
        </Select>
      </label>
      <label className="block space-y-1 text-sm" htmlFor={`${id}-commentaire`}>
        <span className="block">{t('maj.commentaire')}</span>
        <Textarea
          id={`${id}-commentaire`}
          value={commentaire}
          onChange={(e) => setCommentaire(e.target.value)}
        />
      </label>
      <Button type="submit" variant="outline" disabled={envoi || vide}>
        {t('maj.envoyer')}
      </Button>
    </form>
  );
}

/** Avancement par pas de dix : personne ne mesure un objectif au point près. */
const PALIERS_AVANCEMENT = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;

function Cloture({
  envoi,
  onCloturer,
}: {
  envoi: boolean;
  onCloturer: (corps: { issue: IssueObjectif; commentaire?: string }) => Promise<boolean>;
}): React.JSX.Element {
  const t = useTranslations('objectifs');
  const [issue, setIssue] = React.useState<IssueObjectif | ''>('');
  const [commentaire, setCommentaire] = React.useState('');
  const id = React.useId();
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (issue === '') return;
        void onCloturer(
          commentaire.trim() === '' ? { issue } : { issue, commentaire: commentaire.trim() },
        );
      }}
    >
      <label className="space-y-1 text-sm" htmlFor={`${id}-issue`}>
        <span className="block">{t('cloture.issue')}</span>
        <Select
          id={`${id}-issue`}
          className="w-auto"
          value={issue}
          onChange={(e) => setIssue(e.target.value as IssueObjectif | '')}
        >
          <option value="">{t('cloture.choisir')}</option>
          {ISSUES_OBJECTIF.map((valeur) => (
            <option key={valeur} value={valeur}>
              {t(`statuts.${valeur.toLowerCase()}`)}
            </option>
          ))}
        </Select>
      </label>
      <label className="space-y-1 text-sm" htmlFor={`${id}-commentaire`}>
        <span className="block">{t('cloture.commentaire')}</span>
        <Input
          id={`${id}-commentaire`}
          value={commentaire}
          onChange={(e) => setCommentaire(e.target.value)}
        />
      </label>
      <Button type="submit" variant="outline" disabled={envoi || issue === ''}>
        {t('cloture.cloturer')}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// CA-1 — fixer un objectif
// ---------------------------------------------------------------------------

function CreationObjectif({
  employeId,
  onCree,
}: {
  employeId: string;
  onCree: () => void;
}): React.JSX.Element {
  const t = useTranslations('objectifs');
  const permissions = usePermissions();
  const [ouvert, setOuvert] = React.useState(false);
  const [intitule, setIntitule] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [critere, setCritere] = React.useState('');
  const [echeance, setEcheance] = React.useState('');
  const [competenceId, setCompetenceId] = React.useState('');
  const [niveau, setNiveau] = React.useState('3');
  const [competences, setCompetences] = React.useState<readonly CompetenceFiche[]>([]);
  const [refus, setRefus] = React.useState<string | null>(null);
  const [envoi, setEnvoi] = React.useState(false);
  const id = React.useId();
  const lireReferentiel = permissions.has(PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER);

  React.useEffect(() => {
    if (!ouvert || !lireReferentiel) return;
    let vivant = true;
    apiFetch<CompetenceFiche[]>('/competences')
      .then((recu) => {
        if (vivant) setCompetences(recu);
      })
      .catch(() => {
        // Le référentiel est facultatif ici : sans lui, l'objectif se fixe
        // sans compétence visée.
      });
    return () => {
      vivant = false;
    };
  }, [ouvert, lireReferentiel]);

  if (!ouvert) {
    return (
      <Button type="button" onClick={() => setOuvert(true)}>
        {t('creer.ouvrir')}
      </Button>
    );
  }

  const soumettre = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setEnvoi(true);
    setRefus(null);
    try {
      await apiFetch(`/employes/${employeId}/objectifs`, {
        method: 'POST',
        body: {
          intitule: intitule.trim(),
          description: description.trim() === '' ? null : description.trim(),
          critereReussite: critere.trim(),
          echeance,
          competenceVisee: competenceId === '' ? null : { competenceId, niveau: Number(niveau) },
          jalons: [],
        },
      });
      setOuvert(false);
      setIntitule('');
      setDescription('');
      setCritere('');
      setEcheance('');
      setCompetenceId('');
      onCree();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  const critereTropCourt = critere.trim().length < CRITERE_REUSSITE_MIN;

  return (
    <form
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
      onSubmit={(e) => void soumettre(e)}
    >
      <h3 className="font-semibold">{t('creer.titre')}</h3>
      <label className="block space-y-1 text-sm" htmlFor={`${id}-intitule`}>
        <span className="block">{t('creer.intitule')}</span>
        <Input
          id={`${id}-intitule`}
          value={intitule}
          onChange={(e) => setIntitule(e.target.value)}
          required
        />
      </label>
      <label className="block space-y-1 text-sm" htmlFor={`${id}-description`}>
        <span className="block">{t('creer.description')}</span>
        <Textarea
          id={`${id}-description`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      {/* `CA-1` — un critère **mesurable**, avec un exemple sous le champ :
          « améliorer la communication » ne se clôt jamais. */}
      <label className="block space-y-1 text-sm" htmlFor={`${id}-critere`}>
        <span className="block">{t('critere')}</span>
        <Textarea
          id={`${id}-critere`}
          value={critere}
          onChange={(e) => setCritere(e.target.value)}
          aria-describedby={`${id}-exemple`}
          required
        />
      </label>
      <p id={`${id}-exemple`} className="text-muted-foreground text-xs">
        {t('creer.exemple', { minimum: CRITERE_REUSSITE_MIN })}
      </p>
      <label className="block space-y-1 text-sm" htmlFor={`${id}-echeance`}>
        <span className="block">{t('champEcheance')}</span>
        <Input
          id={`${id}-echeance`}
          type="date"
          value={echeance}
          onChange={(e) => setEcheance(e.target.value)}
          required
        />
      </label>
      {lireReferentiel ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-sm" htmlFor={`${id}-competence`}>
            <span className="block">{t('creer.competence')}</span>
            <Select
              id={`${id}-competence`}
              className="w-auto"
              value={competenceId}
              onChange={(e) => setCompetenceId(e.target.value)}
            >
              <option value="">{t('creer.aucuneCompetence')}</option>
              {competences.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.libelle}
                </option>
              ))}
            </Select>
          </label>
          {competenceId === '' ? null : (
            <label className="space-y-1 text-sm" htmlFor={`${id}-niveau`}>
              <span className="block">{t('creer.niveau')}</span>
              <SelecteurNiveau
                id={`${id}-niveau`}
                value={Number(niveau)}
                onChange={(valeur) => setNiveau(String(valeur))}
              />
            </label>
          )}
        </div>
      ) : null}
      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={envoi || intitule.trim() === '' || critereTropCourt || echeance === ''}
        >
          {t('creer.valider')}
        </Button>
        <Button type="button" variant="outline" onClick={() => setOuvert(false)}>
          {t('annuler')}
        </Button>
      </div>
    </form>
  );
}
