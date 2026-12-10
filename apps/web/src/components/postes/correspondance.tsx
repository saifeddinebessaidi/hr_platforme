'use client';

import {
  PERMISSIONS,
  type CompetenceCitee,
  type CorrespondancePoste,
  type DepartementFiche,
  type LigneCorrespondance,
  type SiteFiche,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';

/**
 * Correspondance de talents internes — écran `POS-MAT-001` (`HRP-111`).
 *
 * **La mention de `RG-POS-02` est rendue sans condition** (`CA-3`) : elle
 * n'est ni repliable, ni derrière un onglet, et elle précède la liste — un
 * avertissement qu'on peut fermer est un avertissement qu'on ferme.
 *
 * **Le score n'est jamais affiché seul** : chaque ligne porte, à côté du
 * chiffre, ce qui est couvert et ce qui manque. C'est la forme du contrat
 * (`HRP-110`) autant que celle de l'écran — il n'existe pas de projection
 * courte qu'on aurait pu afficher à la place.
 *
 * **L'écran ne calcule rien** : le classement, les contributions et les
 * écarts viennent du serveur. Les rejouer ici aurait fait la seconde vérité,
 * celle qu'on lit au moment de décider si on recrute à l'extérieur
 * (`HRP-082`, `HRP-096`, `HRP-108`, même engagement).
 */
export function Correspondance({ demandeId }: { demandeId: string }): React.JSX.Element {
  const t = useTranslations('correspondance');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();

  const [departementId, setDepartementId] = React.useState('');
  const [siteId, setSiteId] = React.useState('');
  const [ouverte, setOuverte] = React.useState<string | null>(null);

  const departements = useListe<DepartementFiche>('/departements', 0);
  const sites = useListe<SiteFiche>('/sites', 0);

  const parametres = new URLSearchParams();
  if (departementId) parametres.set('departementId', departementId);
  if (siteId) parametres.set('siteId', siteId);
  const chemin = `/postes/demandes/${demandeId}/correspondance${
    parametres.size === 0 ? '' : `?${parametres.toString()}`
  }`;
  const correspondance = useRessource<CorrespondancePoste>(chemin, 0);

  if (correspondance.erreur) return <p role="alert">{tErreurs(correspondance.erreur)}</p>;

  const resultat = correspondance.valeur;

  return (
    <div className="space-y-6">
      {/* `CA-3` — permanente, non masquable, et **avant** la liste. */}
      <p className="border-border bg-muted rounded-md border px-3 py-2 text-sm" role="note">
        {t('mention')}
      </p>

      {resultat ? (
        <p className="text-muted-foreground text-sm">
          {t('ponderations', {
            requises: resultat.ponderations.COMPETENCES_REQUISES / 100,
            souhaitees: resultat.ponderations.COMPETENCES_SOUHAITEES / 100,
            experience: resultat.ponderations.EXPERIENCE_DOMAINE / 100,
            anciennete: resultat.ponderations.ANCIENNETE_POSTE / 100,
          })}
        </p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <FormField id="correspondance-departement" label={t('filtres.departement')}>
          <select
            className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
            value={departementId}
            onChange={(evenement) => setDepartementId(evenement.target.value)}
          >
            <option value="">{t('filtres.tousDepartements')}</option>
            {departements.items.map((departement) => (
              <option key={departement.id} value={departement.id}>
                {departement.nom}
              </option>
            ))}
          </select>
        </FormField>

        <FormField id="correspondance-site" label={t('filtres.site')}>
          <select
            className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
            value={siteId}
            onChange={(evenement) => setSiteId(evenement.target.value)}
          >
            <option value="">{t('filtres.tousSites')}</option>
            {sites.items.map((site) => (
              <option key={site.id} value={site.id}>
                {site.nom}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      {correspondance.chargement ? <p role="status">{t('chargement')}</p> : null}

      {resultat ? (
        <>
          <p className="text-sm font-medium">
            {t('effectif', { effectif: resultat.effectifConsidere })}
          </p>

          {resultat.lignes.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('aucunDossier')}</p>
          ) : (
            <ul className="divide-border divide-y">
              {resultat.lignes.map((ligne) => (
                <Ligne
                  key={ligne.employeId}
                  ligne={ligne}
                  demandeId={demandeId}
                  ouverte={ouverte === ligne.employeId}
                  basculer={() =>
                    setOuverte((precedente) =>
                      precedente === ligne.employeId ? null : ligne.employeId,
                    )
                  }
                  peutInviter={permissions.has(PERMISSIONS.POSTES_CORRESPONDANCE_CONSULTER)}
                />
              ))}
            </ul>
          )}
        </>
      ) : null}
    </div>
  );
}

function Ligne({
  ligne,
  demandeId,
  ouverte,
  basculer,
  peutInviter,
}: {
  ligne: LigneCorrespondance;
  demandeId: string;
  ouverte: boolean;
  basculer: () => void;
  peutInviter: boolean;
}): React.JSX.Element {
  const t = useTranslations('correspondance');
  const tErreurs = useTranslations('erreurs');
  const [invitation, setInvitation] = React.useState<string | null>(null);

  const inviter = async (): Promise<void> => {
    setInvitation(null);
    try {
      await apiFetch(`/postes/demandes/${demandeId}/inviter/${ligne.employeId}`, {
        method: 'POST',
      });
      setInvitation(t('invite'));
    } catch {
      setInvitation(tErreurs('INTERNAL_ERROR'));
    }
  };

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{ligne.nom}</span>
        <span className="text-muted-foreground text-sm">{ligne.posteActuel}</span>
        {ligne.departement ? (
          <span className="text-muted-foreground text-sm">{ligne.departement.libelle}</span>
        ) : null}
        <span className="ml-auto font-semibold">
          {t('score', { score: ligne.scoreCentiemes / 100 })}
        </span>
      </div>

      {/*
        **Le chiffre ne se lit jamais seul** : couvertes et manquantes sont
        sur la même ligne que lui, et les manquantes sont l'information la
        plus actionnable — c'est elle qui devient un plan de développement.
      */}
      <p className="text-sm">
        {t('couverture', {
          couvertes: ligne.competencesPresentes.length,
          manquantes: ligne.competencesManquantes.length,
        })}
        {ligne.competencesManquantes.length > 0 ? (
          <span className="text-muted-foreground block">
            {t('manquantes', { competences: citer(ligne.competencesManquantes) })}
          </span>
        ) : null}
        {ligne.redistribue ? (
          <span className="text-muted-foreground block text-xs">
            {t('baseReduite', { base: ligne.baseCentiemes / 100 })}
          </span>
        ) : null}
      </p>

      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={basculer} aria-expanded={ouverte}>
          {ouverte ? t('replier') : t('detailler')}
        </Button>
        {peutInviter ? (
          <Button variant="outline" onClick={() => void inviter()}>
            {t('inviter')}
          </Button>
        ) : null}
      </div>

      {invitation ? (
        <p role="status" className="text-sm">
          {invitation}
        </p>
      ) : null}

      {/* `CA-2` — la décomposition, composante par composante. */}
      {ouverte ? (
        <div className="border-border space-y-2 rounded-md border p-3 text-sm">
          <ul className="space-y-1">
            {ligne.contributions.map((contribution) => (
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

          {ligne.ecartsNiveau.length > 0 ? (
            <div>
              <p className="font-medium">{t('ecarts')}</p>
              <ul>
                {ligne.ecartsNiveau.map((ecart) => (
                  <li key={ecart.competenceId}>
                    {t('ecart', {
                      competence: ecart.libelle,
                      requis: ecart.niveauRequis,
                      detenu: ecart.niveauDetenu,
                    })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {ligne.competencesPresentes.length > 0 ? (
            <p className="text-muted-foreground">
              {t('presentes', { competences: citer(ligne.competencesPresentes) })}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function citer(competences: readonly CompetenceCitee[]): string {
  return competences.map((competence) => competence.libelle).join(', ');
}
