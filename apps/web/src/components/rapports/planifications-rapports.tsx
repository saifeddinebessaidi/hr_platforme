'use client';

import {
  CODES_INDICATEUR,
  DESTINATAIRES_MAX,
  FORMATS_RAPPORT_PLANIFIE,
  INDICATEURS,
  JOUR_EXECUTION_MAX_MOIS,
  PERIODICITES_RAPPORT,
  PERMISSIONS,
  REFUS_PLANIFICATION,
  type CodeIndicateur,
  type DepartementFiche,
  type DestinataireEligible,
  type FormatRapportPlanifie,
  type PeriodiciteRapport,
  type PlanificationRapportVue,
  type PlanificationsRapport,
  type SiteFiche,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource, type Traduire } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { Selecteur } from './commun';
import { Input } from '@/components/ui/input';

/**
 * Rapports planifiés par courriel (`HRP-129`, `EXI-REP-04`).
 *
 * **L'écran ne calcule ni ne filtre rien** : les comptes proposables viennent
 * du serveur, calculés par la fonction que la tâche exécute à l'échéance
 * (`porteDuDestinataire`) — proposer un compte que l'envoi écarterait ferait
 * une promesse que le serveur ne tient pas (`HRP-070`). La prochaine
 * échéance aussi : l'horloge du poste ne décide de rien (`HRP-046`).
 *
 * **Chaque destinataire reçoit son périmètre**, et l'écran le **dit** à
 * côté de chaque nom : « l'entreprise » ou « son équipe ». Sans cette
 * mention, un créateur croirait envoyer à un manager le chiffre qu'il lit
 * lui-même.
 */
export function PlanificationsRapports(): React.JSX.Element {
  const t = useTranslations('rapports.planifications');
  const [version, setVersion] = React.useState(0);
  const [edition, setEdition] = React.useState<PlanificationRapportVue | 'nouvelle' | null>(null);
  const [refus, setRefus] = React.useState<string | null>(null);
  const donnees = useRessource<PlanificationsRapport>('/rapports/planifications', version);
  const recharger = (): void => setVersion((v) => v + 1);

  const changerEtat = async (planification: PlanificationRapportVue): Promise<void> => {
    setRefus(null);
    try {
      await apiFetch(`/rapports/planifications/${planification.id}/etat`, {
        method: 'POST',
        body: { active: !planification.active },
      });
      recharger();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        {edition === null ? (
          <Button type="button" onClick={() => setEdition('nouvelle')}>
            {t('creer')}
          </Button>
        ) : null}
      </div>
      <p className="text-muted-foreground text-sm">{t('explication')}</p>

      {donnees.valeur ? (
        <PolitiquePiecesJointes
          autorisees={donnees.valeur.politique.autorisees}
          onChange={recharger}
        />
      ) : null}

      {edition !== null ? (
        <FormulairePlanification
          key={edition === 'nouvelle' ? 'nouvelle' : edition.id}
          initiale={edition === 'nouvelle' ? null : edition}
          onTermine={() => {
            setEdition(null);
            recharger();
          }}
          onAnnule={() => setEdition(null)}
        />
      ) : null}

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}

      {donnees.erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {t('chargementEchoue')}
        </p>
      ) : !donnees.valeur ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('chargement')}
        </p>
      ) : donnees.valeur.planifications.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucune')}</p>
      ) : (
        <ul className="space-y-3">
          {donnees.valeur.planifications.map((p) => (
            <li
              key={p.id}
              className="border-border-soft bg-card shadow-card space-y-1 rounded-xl border p-4 text-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{p.libelle}</span>
                <span>{rythme(p.periodicite, p.jourExecution, t)}</span>
                {/* L'état est un mot, pas une couleur (`HRP-054`). */}
                <span className="font-medium">
                  {p.suspension
                    ? t('etats.suspendue')
                    : p.active
                      ? t('etats.active')
                      : t('etats.enPause')}
                </span>
              </div>
              {p.suspension ? (
                <p className="bg-warning-surface rounded-md p-2">
                  {t(`suspension.${p.suspension.motif.toLowerCase()}`, {
                    createur: p.createur.nom,
                  })}
                </p>
              ) : null}
              <p className="text-muted-foreground">
                {t('destinataires', {
                  noms: p.destinataires.map((d) => d.nom).join(', '),
                })}
              </p>
              <p className="text-muted-foreground">
                {t(`formats.${p.format.toLowerCase()}`)} · {t('createur', { nom: p.createur.nom })}
              </p>
              {p.prochaineEcheance ? (
                <p>{t('prochaine', { date: formatDate(p.prochaineEcheance) })}</p>
              ) : null}
              {p.dernierPassage ? (
                <p className="text-muted-foreground">
                  {t('dernierPassage', {
                    date: formatDate(p.dernierPassage.echeance),
                    debut: formatDate(p.dernierPassage.periode.debut),
                    fin: formatDate(p.dernierPassage.periode.fin),
                    envoyes: p.dernierPassage.envoyes,
                    ecartes: p.dernierPassage.ecartes,
                    echecs: p.dernierPassage.echecs,
                  })}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2 pt-1">
                <Button type="button" size="sm" variant="outline" onClick={() => setEdition(p)}>
                  {t('modifier')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void changerEtat(p)}
                >
                  {p.active ? t('suspendre') : t('reprendre')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * `CA-5` — la décision de l'entreprise. Lue par tous ceux qui planifient,
 * réglée par ceux qui règlent la confidentialité (`HRP-099`) : le droit de
 * planifier n'ouvre pas lui-même la porte qu'il emprunterait.
 */
function PolitiquePiecesJointes({
  autorisees,
  onChange,
}: {
  autorisees: boolean;
  onChange: () => void;
}): React.JSX.Element {
  const t = useTranslations('rapports.planifications');
  const droits = usePermissions();
  const peutRegler = droits.has(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER);
  const [envoi, setEnvoi] = React.useState(false);
  const [erreur, setErreur] = React.useState(false);
  const id = React.useId();

  const basculer = async (valeur: boolean): Promise<void> => {
    setEnvoi(true);
    setErreur(false);
    try {
      await apiFetch('/rapports/planifications/politique', {
        method: 'PUT',
        body: { autorisees: valeur },
      });
      onChange();
    } catch {
      setErreur(true);
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <section
      className="border-border-soft bg-card shadow-card space-y-1 rounded-xl border p-4 text-sm"
      aria-labelledby={`${id}-titre`}
    >
      <h2 id={`${id}-titre`} className="font-semibold">
        {t('politique.titre')}
      </h2>
      {peutRegler ? (
        <label className="flex items-center gap-2" htmlFor={`${id}-case`}>
          <input
            id={`${id}-case`}
            type="checkbox"
            checked={autorisees}
            disabled={envoi}
            onChange={(e) => void basculer(e.target.checked)}
          />
          <span>{t('politique.autoriser')}</span>
        </label>
      ) : (
        <p>{autorisees ? t('politique.autorisees') : t('politique.fermees')}</p>
      )}
      <p className="text-muted-foreground text-xs">{t('politique.aide')}</p>
      {erreur ? (
        <p role="alert" className="text-destructive">
          {t('refus.inattendu')}
        </p>
      ) : null}
    </section>
  );
}

function FormulairePlanification({
  initiale,
  onTermine,
  onAnnule,
}: {
  initiale: PlanificationRapportVue | null;
  onTermine: () => void;
  onAnnule: () => void;
}): React.JSX.Element {
  const t = useTranslations('rapports.planifications');
  const droits = usePermissions();
  const id = React.useId();

  const [indicateur, setIndicateur] = React.useState<CodeIndicateur>(
    initiale?.indicateur ?? CODES_INDICATEUR[0],
  );
  const [periodicite, setPeriodicite] = React.useState<PeriodiciteRapport>(
    initiale?.periodicite ?? 'MENSUELLE',
  );
  const [jour, setJour] = React.useState(String(initiale?.jourExecution ?? 1));
  const [departementId, setDepartementId] = React.useState(initiale?.departementId ?? '');
  const [siteId, setSiteId] = React.useState(initiale?.siteId ?? '');
  const [format, setFormat] = React.useState<FormatRapportPlanifie>(initiale?.format ?? 'LIEN');
  const [choisis, setChoisis] = React.useState<ReadonlySet<string>>(
    new Set(initiale?.destinataires.map((d) => d.userId) ?? []),
  );
  const [refus, setRefus] = React.useState<string | null>(null);
  const [envoi, setEnvoi] = React.useState(false);

  // Les comptes proposables **dépendent de l'indicateur** : celui qui ne lit
  // pas `distribution_scores` n'est pas proposé pour lui (`CA-4`).
  const eligibles = useListe<DestinataireEligible>(
    `/rapports/planifications/destinataires?indicateur=${indicateur}`,
    0,
  );
  const litLaStructure = droits.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER);
  const departements = useListe<DepartementFiche>(litLaStructure ? '/departements' : null, 0);
  const sites = useListe<SiteFiche>(litLaStructure ? '/sites' : null, 0);

  const jourMax = periodicite === 'HEBDOMADAIRE' ? 7 : JOUR_EXECUTION_MAX_MOIS;
  const proposables = new Set(eligibles.items.map((e) => e.userId));
  // Un destinataire déjà choisi mais plus éligible pour cet indicateur n'est
  // pas envoyé : le serveur le refuserait, et le dire avant vaut mieux.
  const retenus = [...choisis].filter((userId) => proposables.has(userId));

  const basculer = (userId: string): void => {
    const suivants = new Set(choisis);
    if (suivants.has(userId)) suivants.delete(userId);
    else suivants.add(userId);
    setChoisis(suivants);
  };

  const soumettre = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setEnvoi(true);
    setRefus(null);
    try {
      await apiFetch(
        initiale ? `/rapports/planifications/${initiale.id}` : '/rapports/planifications',
        {
          method: initiale ? 'PUT' : 'POST',
          body: {
            indicateur,
            periodicite,
            jourExecution: Number(jour),
            departementId: departementId || null,
            siteId: siteId || null,
            destinataires: retenus,
            format,
          },
        },
      );
      onTermine();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <form
      className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4"
      onSubmit={(e) => void soumettre(e)}
    >
      <h2 className="font-semibold">{initiale ? t('titreModifier') : t('titreCreer')}</h2>

      <div className="flex flex-wrap gap-4">
        <div className="space-y-1">
          <label className="block text-sm font-semibold" htmlFor={`${id}-indicateur`}>
            {t('champs.indicateur')}
          </label>
          <Select
            id={`${id}-indicateur`}
            className="w-auto"
            value={indicateur}
            onChange={(e) => setIndicateur(e.target.value as CodeIndicateur)}
          >
            {CODES_INDICATEUR.map((code) => (
              <option key={code} value={code}>
                {INDICATEURS[code].libelle}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <label className="block text-sm font-semibold" htmlFor={`${id}-periodicite`}>
            {t('champs.periodicite')}
          </label>
          <Select
            id={`${id}-periodicite`}
            className="w-auto"
            value={periodicite}
            onChange={(e) => setPeriodicite(e.target.value as PeriodiciteRapport)}
          >
            {PERIODICITES_RAPPORT.map((valeur) => (
              <option key={valeur} value={valeur}>
                {t(`periodicites.${valeur.toLowerCase()}`)}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <label className="block text-sm font-semibold" htmlFor={`${id}-jour`}>
            {t('champs.jour')}
          </label>
          <Input
            id={`${id}-jour`}
            type="number"
            min={1}
            max={jourMax}
            required
            aria-describedby={`${id}-jour-aide`}
            className="w-24"
            value={jour}
            onChange={(e) => setJour(e.target.value)}
          />
          <p id={`${id}-jour-aide`} className="text-muted-foreground text-xs">
            {periodicite === 'HEBDOMADAIRE'
              ? t('aideJour.semaine')
              : t('aideJour.mois', { max: JOUR_EXECUTION_MAX_MOIS })}
          </p>
        </div>
      </div>

      {litLaStructure ? (
        <div className="flex flex-wrap gap-4">
          <Selecteur
            id={`${id}-departement`}
            label={t('champs.departement')}
            valeur={departementId}
            options={departements.items.map((d) => ({ id: d.id, nom: d.nom }))}
            tous={t('tousPerimetres')}
            changer={setDepartementId}
          />
          <Selecteur
            id={`${id}-site`}
            label={t('champs.site')}
            valeur={siteId}
            options={sites.items.map((s) => ({ id: s.id, nom: s.nom }))}
            tous={t('tousPerimetres')}
            changer={setSiteId}
          />
        </div>
      ) : null}
      <p className="text-muted-foreground text-xs">{t('aideFiltres')}</p>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">
          {t('champs.destinataires', { max: DESTINATAIRES_MAX })}
        </legend>
        <p className="text-muted-foreground text-xs">{t('aideDestinataires')}</p>
        {eligibles.chargement ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t('chargement')}
          </p>
        ) : eligibles.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('aucunEligible')}</p>
        ) : (
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {eligibles.items.map((compte) => (
              <li key={compte.userId}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={choisis.has(compte.userId)}
                    onChange={() => basculer(compte.userId)}
                  />
                  <span>{compte.nom}</span>
                  <span className="text-muted-foreground">
                    {t(`portes.${compte.porte.toLowerCase()}`)}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="space-y-1">
        <label className="block text-sm font-semibold" htmlFor={`${id}-format`}>
          {t('champs.format')}
        </label>
        <Select
          id={`${id}-format`}
          className="w-auto"
          value={format}
          aria-describedby={`${id}-format-aide`}
          onChange={(e) => setFormat(e.target.value as FormatRapportPlanifie)}
        >
          {FORMATS_RAPPORT_PLANIFIE.map((valeur) => (
            <option key={valeur} value={valeur}>
              {t(`formats.${valeur.toLowerCase()}`)}
            </option>
          ))}
        </Select>
        <p id={`${id}-format-aide`} className="text-muted-foreground text-xs">
          {t('aideFormat')}
        </p>
      </div>

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={envoi || retenus.length === 0 || jour === ''}>
          {t('enregistrer')}
        </Button>
        <Button type="button" variant="outline" onClick={onAnnule}>
          {t('annuler')}
        </Button>
      </div>
    </form>
  );
}

function rythme(periodicite: PeriodiciteRapport, jour: number, t: Traduire): string {
  return periodicite === 'HEBDOMADAIRE'
    ? t('rythme.hebdomadaire', { jour: t(`joursSemaine.${jour}`) })
    : t(`rythme.${periodicite.toLowerCase()}`, { jour });
}

/** Un refus traduit par son **code**, jamais par le message technique (ADR 0002). */
function messageDeRefus(cause: unknown, t: Traduire): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  switch (cause.details?.[0]?.rule) {
    case REFUS_PLANIFICATION.DESTINATAIRE_EXTERNE:
      return t('refus.externe');
    case REFUS_PLANIFICATION.DESTINATAIRE_NON_ELIGIBLE:
      return t('refus.nonEligible');
    case REFUS_PLANIFICATION.JOUR_HORS_SEMAINE:
      return t('refus.jourSemaine');
    case REFUS_PLANIFICATION.DESTINATAIRES_EN_DOUBLE:
      return t('refus.double');
    default:
      return t('refus.inattendu');
  }
}
