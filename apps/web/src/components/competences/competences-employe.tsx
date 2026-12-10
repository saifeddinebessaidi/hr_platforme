'use client';

import {
  PERMISSIONS,
  type CompetenceDetenue,
  type CompetenceFiche,
  type CompetencesDuDossier,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource, type Traduire } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { ExtractionAssistee } from './extraction-assistee';

/**
 * Onglet « Compétences » de la fiche (`HRP-105`, `HRP-130`).
 *
 * **La saisie manuelle est toujours là** (`CA-7`), au-dessus de l'analyse
 * assistée et indépendante d'elle : une extraction en échec, médiocre ou
 * désactivée ne retire rien à la porte ordinaire. Chaque ligne dit **d'où
 * elle vient** — la source de `HRP-105`, et, quand elle vient d'une
 * proposition, « extraction assistée, validée par » (`CA-3`).
 */
export function CompetencesEmploye({ employeId }: { employeId: string }): React.JSX.Element {
  const t = useTranslations('competences');
  const permissions = usePermissions();
  const [version, setVersion] = React.useState(0);
  const recharger = (): void => setVersion((v) => v + 1);
  const dossier = useRessource<CompetencesDuDossier>(`/employes/${employeId}/competences`, version);

  return (
    <div className="space-y-6">
      {dossier.erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {t('erreurChargement')}
        </p>
      ) : null}
      {dossier.valeur ? <ListeCompetences competences={dossier.valeur.competences} /> : null}

      {dossier.valeur && permissions.has(PERMISSIONS.EMPLOYES_COMPETENCE_RENSEIGNER) ? (
        <SaisieManuelle
          employeId={employeId}
          niveauMax={dossier.valeur.niveauMax}
          version={version}
          apres={recharger}
        />
      ) : null}

      {permissions.has(PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE) ? (
        <ExtractionAssistee employeId={employeId} version={version} apres={recharger} />
      ) : null}
    </div>
  );
}

export function ListeCompetences({
  competences,
}: {
  competences: readonly CompetenceDetenue[];
}): React.JSX.Element {
  const t = useTranslations('competences');
  if (competences.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('aucune')}</p>;
  }
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('legende')}</caption>
      <thead>
        <tr className="text-muted-foreground text-left">
          <th scope="col" className="py-1 pr-3 font-medium">
            {t('colonnes.competence')}
          </th>
          <th scope="col" className="py-1 pr-3 font-medium">
            {t('colonnes.niveau')}
          </th>
          <th scope="col" className="py-1 font-medium">
            {t('colonnes.provenance')}
          </th>
        </tr>
      </thead>
      <tbody>
        {competences.map((competence) => (
          <tr key={competence.id} className="border-border border-t align-top">
            <td className="py-2 pr-3">
              {competence.libelle}
              <span className="text-muted-foreground block text-xs">
                {t(`categories.${competence.categorie.toLowerCase()}`)}
              </span>
            </td>
            <td className="py-2 pr-3">{competence.niveau}</td>
            <td className="py-2">
              {competence.extractionAssistee ? (
                <span className="block">
                  {t('provenance.extraction', { acteur: competence.confirmeeParNom ?? '—' })}
                </span>
              ) : (
                <span className="block">{t(`provenance.${competence.source.toLowerCase()}`)}</span>
              )}
              <span className="text-muted-foreground block text-xs">
                {competence.confirmeeLe
                  ? t('confirmeeLe', {
                      nom: competence.confirmeeParNom ?? '—',
                      date: formatDate(competence.confirmeeLe),
                    })
                  : t('nonConfirmee')}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SaisieManuelle({
  employeId,
  niveauMax,
  version,
  apres,
}: {
  employeId: string;
  niveauMax: number;
  version: number;
  apres: () => void;
}): React.JSX.Element {
  const t = useTranslations('competences');
  const referentiel = useRessource<CompetenceFiche[]>('/competences', version);
  const [competenceId, setCompetenceId] = React.useState('');
  const [niveau, setNiveau] = React.useState(1);
  const [refus, setRefus] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const actives = (referentiel.valeur ?? []).filter((c) => !c.archivee);

  const enregistrer = async (evenement: React.FormEvent): Promise<void> => {
    evenement.preventDefault();
    if (competenceId === '') return;
    setEnCours(true);
    setRefus(null);
    try {
      await apiFetch(`/employes/${employeId}/competences`, {
        method: 'POST',
        body: { competenceId, niveau },
      });
      setCompetenceId('');
      apres();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    } finally {
      setEnCours(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void enregistrer(e)}
      className="border-border space-y-3 rounded-md border p-4"
      aria-labelledby="saisie-manuelle-titre"
    >
      <h3 id="saisie-manuelle-titre" className="font-semibold">
        {t('saisie.titre')}
      </h3>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="saisie-competence" className="text-sm font-semibold">
            {t('saisie.competence')}
          </label>
          <select
            id="saisie-competence"
            className="border-input bg-background h-9 rounded-md border px-3 text-sm"
            value={competenceId}
            onChange={(e) => setCompetenceId(e.target.value)}
          >
            <option value="">{t('saisie.choisir')}</option>
            {actives.map((c) => (
              <option key={c.id} value={c.id}>
                {c.libelle}
              </option>
            ))}
          </select>
        </div>
        <ChoixNiveau id="saisie-niveau" niveau={niveau} niveauMax={niveauMax} changer={setNiveau} />
        <Button type="submit" disabled={enCours || competenceId === ''}>
          {t('saisie.enregistrer')}
        </Button>
      </div>
      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}
    </form>
  );
}

export function ChoixNiveau({
  id,
  niveau,
  niveauMax,
  changer,
}: {
  id: string;
  niveau: number;
  niveauMax: number;
  changer: (niveau: number) => void;
}): React.JSX.Element {
  const t = useTranslations('competences');
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {t('colonnes.niveau')}
      </label>
      <select
        id={id}
        className="border-input bg-background h-9 rounded-md border px-3 text-sm"
        value={niveau}
        onChange={(e) => changer(Number(e.target.value))}
      >
        {Array.from({ length: niveauMax }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Un refus traduit par son **code**, jamais par le message technique (ADR 0002). */
export function messageDeRefus(cause: unknown, t: Traduire): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  const detail = cause.details?.[0];
  switch (detail?.rule) {
    case 'extraction-desactivee':
      return t('refus.desactivee');
    case 'extraction-conditions-a-renouveler':
      return t('refus.conditionsARenouveler');
    case 'extraction-propre-dossier':
      return t('refus.propreDossier');
    case 'extraction-document-non-analysable':
      return t(
        `refus.documentNonAnalysable.${String(detail.params?.motif ?? 'FORMAT').toLowerCase()}`,
      );
    case 'extraction-creation-non-autorisee':
      return t('refus.creationNonAutorisee');
    case 'proposition-deja-tranchee':
      return t('refus.dejaTranchee', {
        par: String(detail.params?.par ?? '—'),
      });
    case 'competence-confirmee':
      return t('refus.confirmeeParManager');
    case 'competence-archivee':
      return t('refus.archivee');
    case 'niveau-hors-echelle':
      return t('refus.horsEchelle');
    case 'libelle-deja-pris':
      return t('refus.libellePris');
    default:
      return t('refus.inattendu');
  }
}
