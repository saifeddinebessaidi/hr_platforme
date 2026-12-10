'use client';

import {
  CATEGORIES_COMPETENCE,
  PERMISSIONS,
  motifNonAnalysable,
  type CategorieCompetence,
  type CompetenceFiche,
  type DocumentFiche,
  type ExtractionCompetences,
  type ExtractionsDuDossier,
  type PropositionCompetence,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { ChoixNiveau, messageDeRefus } from './competences-employe';

/**
 * Extraction assistée (`HRP-130`).
 *
 * **Rien n'entre au dossier sans un geste par proposition** (`CA-1`) : il n'y
 * a ni « tout valider » ni case cochée d'avance — un lot validé d'un clic
 * serait exactement l'application automatique que le ticket refuse.
 * L'écran **dit ce qui a été transmis** (`CA-6`) : fournisseur, caractères,
 * effacements et troncature voyagent avec l'analyse et sont rendus ici.
 */
export function ExtractionAssistee({
  employeId,
  version,
  apres,
}: {
  employeId: string;
  version: number;
  apres: () => void;
}): React.JSX.Element | null {
  const t = useTranslations('competences.extraction');
  const tc = useTranslations('competences');
  const [versionLocale, setVersionLocale] = React.useState(0);
  const etat = useRessource<ExtractionsDuDossier>(
    `/employes/${employeId}/competences/extractions`,
    version + versionLocale,
  );
  const documents = useRessource<DocumentFiche[]>(`/employes/${employeId}/documents`, version);
  const [documentId, setDocumentId] = React.useState('');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  if (etat.erreur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('erreurChargement')}
      </p>
    );
  }
  const donnees = etat.valeur;
  if (!donnees) return null;

  // Le format n'est connu qu'au serveur : on écarte ici ce qui se sait déjà.
  const analysables = (documents.valeur ?? []).filter(
    (d) =>
      motifNonAnalysable({ categorie: d.categorie, sensibilite: d.sensibilite, type: null }) ===
      null,
  );

  const lancer = async (evenement: React.FormEvent): Promise<void> => {
    evenement.preventDefault();
    if (documentId === '') return;
    setEnCours(true);
    setRefus(null);
    try {
      await apiFetch(`/employes/${employeId}/competences/extractions`, {
        method: 'POST',
        body: { documentId },
      });
      setDocumentId('');
      setVersionLocale((v) => v + 1);
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, tc));
    } finally {
      setEnCours(false);
    }
  };

  return (
    <section
      aria-labelledby="extraction-titre"
      className="border-border space-y-4 rounded-md border p-4"
    >
      <header className="space-y-1">
        <h3 id="extraction-titre" className="font-semibold">
          {t('titre')}
        </h3>
        <p className="text-muted-foreground text-sm">{t('aide')}</p>
        <p className="text-muted-foreground text-xs">
          {t('fournisseur', {
            nom: donnees.politique.fournisseur.nom,
            hebergement: donnees.politique.fournisseur.hebergement,
          })}
        </p>
      </header>

      {!donnees.politique.active ? (
        <p className="text-sm" role="status">
          {donnees.politique.conditionsARenouveler ? t('conditionsARenouveler') : t('desactivee')}
        </p>
      ) : !donnees.lancementPossible ? (
        <p className="text-sm" role="status">
          {t('propreDossier')}
        </p>
      ) : (
        <form onSubmit={(e) => void lancer(e)} className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label htmlFor="extraction-document" className="text-sm font-semibold">
              {t('document')}
            </label>
            <select
              id="extraction-document"
              className="border-input bg-background h-9 rounded-md border px-3 text-sm"
              value={documentId}
              onChange={(e) => setDocumentId(e.target.value)}
            >
              <option value="">{t('choisirDocument')}</option>
              {analysables.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.titre}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" disabled={enCours || documentId === ''}>
            {enCours ? t('analyseEnCours') : t('lancer')}
          </Button>
          {analysables.length === 0 && documents.valeur ? (
            <p className="text-muted-foreground w-full text-xs">{t('aucunDocument')}</p>
          ) : null}
        </form>
      )}
      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}

      {donnees.extractions.map((extraction) => (
        <Extraction
          key={extraction.id}
          extraction={extraction}
          niveauMax={donnees.niveauMax}
          version={version + versionLocale}
          apres={() => {
            setVersionLocale((v) => v + 1);
            apres();
          }}
        />
      ))}
    </section>
  );
}

function Extraction({
  extraction,
  niveauMax,
  version,
  apres,
}: {
  extraction: ExtractionCompetences;
  niveauMax: number;
  version: number;
  apres: () => void;
}): React.JSX.Element {
  const t = useTranslations('competences.extraction');
  const enAttente = extraction.propositions.filter((p) => p.statut === 'PROPOSEE');
  const tranchees = extraction.propositions.filter((p) => p.statut !== 'PROPOSEE');
  const effaces = Object.entries(extraction.effacements).filter(([, nombre]) => (nombre ?? 0) > 0);

  return (
    <article className="border-border space-y-3 border-t pt-3">
      <header>
        <p className="text-sm font-semibold">{extraction.documentTitre}</p>
        <p className="text-muted-foreground text-xs">
          {t('lancee', {
            nom: extraction.lanceeParNom ?? '—',
            date: formatDateTime(extraction.lanceeLe),
          })}
        </p>
        <p className="text-muted-foreground text-xs">
          {t('transmis', {
            fournisseur: extraction.fournisseur,
            caracteres: extraction.caracteresTransmis,
          })}
          {extraction.tronque ? ` ${t('tronque')}` : ''}
        </p>
        {effaces.length > 0 ? (
          <p className="text-muted-foreground text-xs">
            {t('effacements', {
              liste: effaces
                .map(
                  ([categorie, nombre]) =>
                    `${t(`categoriesEffacement.${categorie.toLowerCase()}`)} (${nombre})`,
                )
                .join(', '),
            })}
          </p>
        ) : null}
      </header>

      {extraction.statut === 'ECHEC' ? (
        <p role="status" className="text-sm">
          {t(`echec.${(extraction.motifEchec ?? 'FORMAT_NON_LISIBLE').toLowerCase()}`)}
        </p>
      ) : extraction.propositions.length === 0 ? (
        <p className="text-sm">{t('aucuneProposition')}</p>
      ) : null}

      {enAttente.length > 0 ? (
        <ul className="space-y-3">
          {enAttente.map((proposition) => (
            <Proposition
              key={proposition.id}
              proposition={proposition}
              niveauMax={niveauMax}
              version={version}
              apres={apres}
            />
          ))}
        </ul>
      ) : null}

      {tranchees.length > 0 ? (
        <ul className="text-muted-foreground space-y-1 text-xs">
          {tranchees.map((p) => (
            <li key={p.id}>
              {t(`statut.${p.statut.toLowerCase()}`, {
                libelle: p.libelleDetecte,
                nom: p.decideeParNom ?? '—',
              })}
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

function Proposition({
  proposition,
  niveauMax,
  version,
  apres,
}: {
  proposition: PropositionCompetence;
  niveauMax: number;
  version: number;
  apres: () => void;
}): React.JSX.Element {
  const t = useTranslations('competences.extraction');
  const tc = useTranslations('competences');
  const permissions = usePermissions();
  const peutCreer = permissions.has(PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER);
  const referentiel = useRessource<CompetenceFiche[]>('/competences', version);
  const [competenceId, setCompetenceId] = React.useState(
    proposition.rapprochement?.competenceId ?? '',
  );
  const [niveau, setNiveau] = React.useState(
    Math.min(proposition.dejaDetenue?.niveau ?? 1, niveauMax),
  );
  const [categorie, setCategorie] = React.useState<CategorieCompetence>('TECHNIQUE');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);
  const idBase = `proposition-${proposition.id}`;

  const decider = async (corps: Record<string, unknown>): Promise<void> => {
    setEnCours(true);
    setRefus(null);
    try {
      await apiFetch(`/competences/propositions/${proposition.id}/decider`, {
        method: 'POST',
        body: corps,
      });
      apres();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, tc));
    } finally {
      setEnCours(false);
    }
  };

  const actives = (referentiel.valeur ?? []).filter((c) => !c.archivee);

  return (
    <li className="bg-muted/40 space-y-2 rounded-md p-3" aria-labelledby={`${idBase}-libelle`}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span id={`${idBase}-libelle`} className="font-medium">
          {proposition.libelleDetecte}
        </span>
        <span className="text-muted-foreground text-xs">
          {t('confiance', { valeur: proposition.confiance })}
        </span>
        {proposition.incertaine ? (
          <span className="text-xs font-semibold">{t('incertaine')}</span>
        ) : null}
      </div>
      {proposition.extrait ? (
        <blockquote className="text-muted-foreground border-border border-l-2 pl-2 text-xs">
          {proposition.extrait}
        </blockquote>
      ) : null}
      <p className="text-xs">
        {proposition.rapprochement
          ? t(proposition.rapprochement.exact ? 'rapprochementExact' : 'rapprochementProche', {
              libelle: proposition.rapprochement.libelle,
              similarite: proposition.rapprochement.similarite,
            })
          : t('sansRapprochement')}
        {proposition.dejaDetenue
          ? ` ${t('dejaDetenue', { niveau: proposition.dejaDetenue.niveau })}`
          : ''}
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor={`${idBase}-competence`} className="text-sm font-semibold">
            {t('competenceRetenue')}
          </label>
          <select
            id={`${idBase}-competence`}
            className="border-input bg-background h-9 rounded-md border px-3 text-sm"
            value={competenceId}
            onChange={(e) => setCompetenceId(e.target.value)}
          >
            <option value="">{t('choisirCompetence')}</option>
            {actives.map((c) => (
              <option key={c.id} value={c.id}>
                {c.libelle}
              </option>
            ))}
          </select>
        </div>
        <ChoixNiveau
          id={`${idBase}-niveau`}
          niveau={niveau}
          niveauMax={niveauMax}
          changer={setNiveau}
        />
        <Button
          type="button"
          disabled={enCours || competenceId === ''}
          onClick={() => void decider({ decision: 'VALIDER', competenceId, niveau })}
        >
          {t('valider')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={enCours}
          onClick={() => void decider({ decision: 'REJETER' })}
        >
          {t('rejeter')}
        </Button>
      </div>

      {peutCreer && !proposition.rapprochement?.exact ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label htmlFor={`${idBase}-categorie`} className="text-sm font-semibold">
              {t('categorie')}
            </label>
            <select
              id={`${idBase}-categorie`}
              className="border-input bg-background h-9 rounded-md border px-3 text-sm"
              value={categorie}
              onChange={(e) => setCategorie(e.target.value as CategorieCompetence)}
            >
              {CATEGORIES_COMPETENCE.map((c) => (
                <option key={c} value={c}>
                  {tc(`categories.${c.toLowerCase()}`)}
                </option>
              ))}
            </select>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={enCours}
            onClick={() =>
              void decider({
                decision: 'CREER',
                libelle: proposition.libelleDetecte,
                categorie,
                niveau,
              })
            }
          >
            {t('creer', { libelle: proposition.libelleDetecte })}
          </Button>
        </div>
      ) : null}

      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}
    </li>
  );
}
