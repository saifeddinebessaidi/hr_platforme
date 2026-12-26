'use client';

import { PERMISSIONS, NIVEAU_COMPETENCE_MAX_DEFAUT, type PreRemplissageEmploye } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { Input } from '@/components/ui/input';

/**
 * Compétences du poste, **proposées** au dossier recruté (`HRP-115`, `CA-5`).
 *
 * Trois décisions portent ce bloc.
 *
 * **Rien n'est appliqué d'office**, et c'est la lettre du critère : une
 * compétence exigée par une fiche de poste est ce qu'on **attend** de la
 * personne, pas ce qu'on a **observé** chez elle — les inscrire à la
 * création aurait affirmé un niveau que personne n'a jamais évalué, et le
 * référentiel aurait cessé de valoir pour une décision de mobilité
 * (`HRP-105`, qui fait de la source la donnée qui pèse).
 *
 * **Le niveau proposé est le niveau exigé**, et il se corrige : c'est la
 * seule valeur de départ que le poste connaisse, et en inventer une autre
 * aurait demandé une règle que personne n'a écrite.
 *
 * **Chaque ligne part par la porte ordinaire** (`POST /employes/:id/
 * competences`) : la source est déduite de la relation au serveur
 * (`HRP-105`), et un second chemin d'écriture aurait permis d'annoncer une
 * validation du manager là où il n'y a qu'un pré-remplissage.
 */
export function CompetencesProposees({
  employeId,
  demandePosteId,
}: {
  employeId: string;
  demandePosteId: string;
}): React.JSX.Element | null {
  const t = useTranslations('cloture');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();

  const pre = useRessource<PreRemplissageEmploye>(
    `/postes/demandes/${demandePosteId}/pre-remplissage-employe`,
    0,
  );

  const [retenues, setRetenues] = React.useState<Record<string, number>>({});
  const [enCours, setEnCours] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [fait, setFait] = React.useState(false);

  if (!permissions.has(PERMISSIONS.EMPLOYES_COMPETENCE_RENSEIGNER)) return null;
  if (pre.erreur) return null;
  if (!pre.valeur || pre.valeur.competences.length === 0) return null;

  const competences = pre.valeur.competences;

  function basculer(competenceId: string, niveauMin: number): void {
    setRetenues((precedent) => {
      const suite = { ...precedent };
      if (competenceId in suite) delete suite[competenceId];
      else suite[competenceId] = niveauMin;
      return suite;
    });
  }

  async function confirmer(): Promise<void> {
    setEnCours(true);
    setErreur(null);
    try {
      for (const [competenceId, niveau] of Object.entries(retenues)) {
        await apiFetch(`/employes/${employeId}/competences`, {
          method: 'POST',
          body: { competenceId, niveau },
        });
      }
      setFait(true);
      setRetenues({});
    } catch {
      setErreur(tErreurs('INTERNAL_ERROR'));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <section aria-labelledby="competences-proposees" className="space-y-3">
      <h2 id="competences-proposees" className="text-lg font-semibold">
        {t('competences.titre')}
      </h2>
      <p className="text-muted-foreground text-sm">{t('competences.explication')}</p>

      {erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur}
        </p>
      ) : null}
      {fait ? (
        <p role="status" className="text-sm">
          {t('competences.enregistrees')}
        </p>
      ) : null}

      <ul className="space-y-2">
        {competences.map((competence) => (
          <li key={competence.competenceId} className="flex items-center gap-3 text-sm">
            <input
              id={`competence-${competence.competenceId}`}
              type="checkbox"
              checked={competence.competenceId in retenues}
              onChange={() => basculer(competence.competenceId, competence.niveauMin)}
            />
            <label htmlFor={`competence-${competence.competenceId}`} className="flex-1">
              {t('competences.ligne', {
                libelle: competence.libelle,
                exigence: t(`competences.exigences.${competence.exigence.toLowerCase()}`),
                niveau: competence.niveauMin,
                max: NIVEAU_COMPETENCE_MAX_DEFAUT,
              })}
            </label>
            {competence.competenceId in retenues ? (
              <label className="flex items-center gap-2">
                {t('competences.niveau')}
                <Input
                  type="number"
                  min={1}
                  max={NIVEAU_COMPETENCE_MAX_DEFAUT}
                  value={retenues[competence.competenceId]}
                  onChange={(evenement) =>
                    setRetenues((precedent) => ({
                      ...precedent,
                      [competence.competenceId]: Number(evenement.target.value),
                    }))
                  }
                  className="w-16"
                />
              </label>
            ) : null}
          </li>
        ))}
      </ul>

      <Button
        type="button"
        onClick={() => void confirmer()}
        disabled={enCours || Object.keys(retenues).length === 0}
      >
        {t('competences.confirmer')}
      </Button>
    </section>
  );
}
