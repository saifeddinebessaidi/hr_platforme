'use client';

import {
  PERMISSIONS,
  nomDuPays,
  type DepartementFiche,
  type EntreeHistoriqueAffichee,
  type EmployeFiche,
  type EquipeFiche,
  type FicheEmployeComplete,
  type GradeFiche,
  type ReponseSalaire,
  type RoleRhFiche,
  type SiteFiche,
} from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource } from '@/components/common/ressources';
import { apiFetch } from '@/lib/api';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { HistoriquePerformance } from '@/components/performance/historique-performance';
import { ChangementEnAttente } from './changements-dossier';
import { ChecklistsEmploye } from './checklists-employe';
import { CompetencesEmploye } from '@/components/competences/competences-employe';
import { CongesEmploye } from '@/components/conges/conges-employe';
import { ObjectifsEmploye } from '@/components/objectifs/objectifs';
import { PrimesEmploye } from '@/components/primes/primes-employe';
import { DocumentsEmploye } from './documents';
import { formatDate, dateFr } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Écran `EMP-PRO-001` — fiche employé (HRP-040).
 *
 * **Cet écran ne filtre rien.** Il affiche ce que le serveur lui a donné, et
 * c'est tout le sujet du ticket : la projection est appliquée à la source
 * (`CA-3`), les onglets viennent de la réponse (`CA-2`), et le lien vers le
 * manager suit un drapeau calculé au serveur (`CA-5`). Un écran qui déciderait
 * lui-même de masquer laisserait les données dans le corps de la réponse, à
 * un onglet réseau de distance.
 *
 * La lecture seule d'un dossier parti (`CA-4`) est, elle, une affaire
 * d'écran : le dossier d'un ancien salarié reste **corrigible** — une
 * attestation à rééditer, un nom mal orthographié sur un solde de tout
 * compte — et verrouiller l'API interdirait des gestes légitimes. Ce que
 * l'écran fait, c'est ne plus proposer la modification par défaut et dire
 * pourquoi.
 */

export function FicheEmploye({
  employeId,
  ongletInitial,
}: {
  employeId: string;
  ongletInitial?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();

  const fiche = useRessource<FicheEmployeComplete>(`/employes/${employeId}`, 0);
  // Archivés compris : un dossier garde le nom de son rattachement.
  const sites = useListe<SiteFiche>('/sites?inclureArchives=true', 0);
  const departements = useListe<DepartementFiche>('/departements?inclureArchives=true', 0);
  const equipes = useListe<EquipeFiche>('/equipes?inclureArchives=true', 0);
  const roles = useListe<RoleRhFiche>('/roles-rh?inclureArchives=true', 0);
  const grades = useListe<GradeFiche>('/grades?inclureArchives=true', 0);

  // `?onglet=` est lu par la page serveur (liens du centre d'actions RH) ;
  // un onglet inconnu retombe sur « informations » par la règle d'en dessous.
  const [onglet, setOnglet] = React.useState(ongletInitial ?? 'informations');

  if (fiche.chargement) return <p role="status">{t('chargement')}</p>;
  if (fiche.erreur) return <p role="alert">{tErreurs(fiche.erreur)}</p>;

  const complete = fiche.valeur;
  if (!complete) return <p role="alert">{tErreurs('NOT_FOUND')}</p>;

  const employe = complete.employe;
  const parti = employe.statut === 'LEFT';
  const peutModifier = permissions.has(PERMISSIONS.EMPLOYES_FICHE_MODIFIER);

  const nommer = (
    liste: readonly { id: string; nom: string }[],
    id: string | null,
  ): string | null => (id === null ? null : (liste.find((item) => item.id === id)?.nom ?? null));

  const onglets = complete.onglets.includes(onglet) ? onglet : 'informations';

  return (
    <div className="space-y-6">
      {/* `CA-4` — le bandeau dit le départ et sa date, avant tout le reste. */}
      {parti ? (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('fiche.bandeauDepart', { date: dateFr(employe.dateSortie ?? '') })}
        </p>
      ) : null}

      {/* Quatre yeux — ce qui attend d'être approuvé n'est pas encore sur la fiche. */}
      <ChangementEnAttente employeId={employe.id} />

      <header className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {employe.prenom} {employe.nom}
            </h1>
            <p className="text-muted-foreground text-sm">{employe.poste}</p>
          </div>

          <div className="flex items-center gap-3">
            <span className="border-border rounded-full border px-3 py-1 text-xs font-medium">
              {t(`statuts.${employe.statut.toLowerCase()}`)}
            </span>
            {peutModifier && !parti ? (
              <Button asChild variant="outline">
                <Link href={`/employes/${employe.id}/modifier`}>{t('actions.modifier')}</Link>
              </Button>
            ) : null}
          </div>
        </div>

        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <Donnee libelle={t('champs.matricule')} valeur={employe.matricule} />
          <Donnee
            libelle={t('champs.departement')}
            valeur={nommer(departements.items, employe.departementId)}
          />
          <Donnee libelle={t('champs.equipe')} valeur={nommer(equipes.items, employe.equipeId)} />
          <Donnee
            libelle={t('champs.role')}
            valeur={nommer(roles.items, employe.roleId) ?? employe.poste}
          />
          <Donnee libelle={t('champs.site')} valeur={nommer(sites.items, employe.siteId)} />
          <Donnee
            libelle={t('champs.manager')}
            valeur={
              complete.manager ? (
                /*
                 * `CA-5` — le nom est toujours rendu, le lien ne l'est pas.
                 * `accessible` vient du serveur : un manager n'appartient pas à
                 * sa propre équipe directe, et le navigateur n'a aucun moyen de
                 * le savoir.
                 */
                complete.manager.accessible ? (
                  <Link
                    href={`/employes/${complete.manager.id}`}
                    className="text-primary underline"
                  >
                    {complete.manager.prenom} {complete.manager.nom}
                  </Link>
                ) : (
                  `${complete.manager.prenom} ${complete.manager.nom}`
                )
              ) : complete.managerAttendu ? (
                t('fiche.managerAttendu', { reference: complete.managerAttendu })
              ) : null
            }
          />
        </dl>
      </header>

      <div role="tablist" aria-label={t('fiche.onglets')} className="flex flex-wrap gap-1">
        {complete.onglets.map((candidat) => (
          <button
            key={candidat}
            type="button"
            role="tab"
            id={`onglet-${candidat}`}
            aria-selected={onglets === candidat}
            aria-controls={`panneau-${candidat}`}
            onClick={() => setOnglet(candidat)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium',
              onglets === candidat
                ? 'bg-primary text-primary-foreground'
                : 'hover:bg-muted text-muted-foreground',
            )}
          >
            {t(`fiche.onglet.${candidat}`)}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panneau-${onglets}`} aria-labelledby={`onglet-${onglets}`}>
        {onglets === 'informations' ? (
          <Informations employe={employe} grade={nommer(grades.items, employe.gradeId)} />
        ) : null}
        {onglets === 'equipe' ? <Equipe employeId={employe.id} /> : null}
        {onglets === 'conges' ? <CongesEmploye employeId={employe.id} /> : null}
        {onglets === 'historique' ? <Historique employeId={employe.id} /> : null}
        {/* `HRP-094` — le parcours d'évaluations, à ne pas confondre avec
            l'historique professionnel de l'onglet voisin : l'un dit ce qu'on
            a fait du poste, l'autre comment il a été tenu. */}
        {onglets === 'performance' ? <HistoriquePerformance employeId={employe.id} /> : null}
        {onglets === 'documents' ? (
          <DocumentsEmploye chemin={`/employes/${employe.id}/documents`} />
        ) : null}
        {onglets === 'checklists' ? <ChecklistsEmploye employeId={employe.id} /> : null}
        {onglets === 'primes' ? <PrimesEmploye employeId={employe.id} /> : null}
        {onglets === 'objectifs' ? <ObjectifsEmploye employeId={employe.id} /> : null}
        {onglets === 'competences' ? <CompetencesEmploye employeId={employe.id} /> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Onglets
// ---------------------------------------------------------------------------

function Informations({
  employe,
  grade,
}: {
  employe: EmployeFiche;
  grade: string | null;
}): React.JSX.Element {
  const t = useTranslations('employes');
  const permissions = usePermissions();
  const peutLireSalaire = permissions.has(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);

  const salaire = useRessource<ReponseSalaire>(
    peutLireSalaire ? `/employes/${employe.id}/salaire` : null,
    0,
  );

  return (
    <div className="space-y-6">
      <Bloc titre={t('sections.contrat')}>
        <Donnee libelle={t('champs.emailPro')} valeur={employe.emailPro} />
        <Donnee libelle={t('champs.dateEmbauche')} valeur={formatDate(employe.dateEmbauche)} />
        <Donnee libelle={t('champs.grade')} valeur={grade} />
        <Donnee
          libelle={t('champs.regimeHeures')}
          valeur={employe.regimeHeures ? t('regime', { heures: employe.regimeHeures }) : null}
        />
      </Bloc>

      {/*
        `CA-3` — sans `employes.coordonnees.consulter`, ces clés ne sont pas
        dans la réponse. La section disparaît : elle n'est pas affichée vide,
        ce qui laisserait croire que le dossier ne les porte pas.
      */}
      {employe.coordonneesLisibles ? (
        <Bloc titre={t('sections.coordonnees')}>
          <Donnee
            libelle={t('champs.genre')}
            valeur={employe.genre ? t(`genres.${employe.genre.toLowerCase()}`) : null}
          />
          <Donnee
            libelle={t('champs.dateNaissance')}
            valeur={employe.dateNaissance ? formatDate(employe.dateNaissance) : null}
          />
          <Donnee libelle={t('champs.telephone')} valeur={employe.telephone ?? null} />
          <Donnee
            libelle={t('champs.telephonePersonnel')}
            valeur={employe.telephonePersonnel ?? null}
          />
          <Donnee libelle={t('champs.emailPersonnel')} valeur={employe.emailPersonnel ?? null} />
          <Donnee libelle={t('champs.adresse')} valeur={employe.adresse ?? null} />
          <Donnee libelle={t('champs.ville')} valeur={employe.ville ?? null} />
          <Donnee
            libelle={t('champs.pays')}
            valeur={employe.pays ? nomDuPays(employe.pays) : null}
          />
          <Donnee
            libelle={t('champs.contactUrgenceNom')}
            valeur={employe.contactUrgenceNom ?? null}
          />
        </Bloc>
      ) : (
        <p role="note" className="text-muted-foreground text-sm">
          {t('fiche.coordonneesFermees')}
        </p>
      )}

      {peutLireSalaire ? (
        <Bloc titre={t('sections.salaire')}>
          <Donnee
            libelle={t('champs.montant')}
            valeur={
              salaire.valeur?.salaire
                ? `${salaire.valeur.salaire.montant} ${salaire.valeur.salaire.devise}`
                : null
            }
          />
          <Donnee libelle={t('champs.effetAu')} valeur={salaire.valeur?.salaire?.effetAu ?? null} />
        </Bloc>
      ) : null}
    </div>
  );
}

function Equipe({ employeId }: { employeId: string }): React.JSX.Element {
  const t = useTranslations('employes');
  const equipe = useListe<EmployeFiche>(`/employes/${employeId}/equipe`, 0);

  if (equipe.chargement) return <p role="status">{t('chargement')}</p>;
  if (equipe.items.length === 0) return <p>{t('fiche.equipeVide')}</p>;

  return (
    <ul className="space-y-2">
      {equipe.items.map((membre) => (
        <li key={membre.id} className="border-border rounded-md border px-3 py-2 text-sm">
          <Link href={`/employes/${membre.id}`} className="text-primary underline">
            {membre.prenom} {membre.nom}
          </Link>
          <span className="text-muted-foreground"> — {membre.poste}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Le parcours du dossier (`HRP-043`).
 *
 * Trois états cohabitent dans la même liste, et c'est voulu : appliqué, **à
 * venir** (`CA-2`) et **corrigé** (`CA-5`). Les séparer en trois sections
 * ferait perdre la chronologie, qui est tout l'intérêt d'un parcours.
 */
function Historique({ employeId }: { employeId: string }): React.JSX.Element {
  const t = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutCorriger = permissions.has(PERMISSIONS.EMPLOYES_FICHE_MODIFIER);

  const [version, setVersion] = React.useState(0);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const entrees = useListe<EntreeHistoriqueAffichee>(`/employes/${employeId}/historique`, version);

  async function corriger(id: string): Promise<void> {
    setErreur(null);
    try {
      await apiFetch(`/employes/${employeId}/historique/${id}`, {
        method: 'PATCH',
        body: { motif: t('historique.motifParDefaut') },
      });
      setVersion((n) => n + 1);
    } catch {
      setErreur(tErreurs('INTERNAL_ERROR'));
    }
  }

  if (entrees.chargement) return <p role="status">{t('chargement')}</p>;
  if (entrees.items.length === 0) return <p>{t('historique.vide')}</p>;

  return (
    <div className="space-y-3">
      {erreur ? (
        <p role="alert" className="text-destructive-on-surface text-sm">
          {erreur}
        </p>
      ) : null}

      <ol className="space-y-2">
        {entrees.items.map((entree) => (
          <li
            key={entree.id}
            className="border-border flex flex-wrap items-baseline justify-between gap-2 rounded-md border px-3 py-2 text-sm"
          >
            <div className={entree.corrigee ? 'text-muted-foreground line-through' : undefined}>
              <span className="font-medium">
                {t(`historique.types.${entree.type.toLowerCase()}`)}
              </span>{' '}
              <span>
                {t('historique.transition', {
                  avant: entree.avant ?? t('fiche.nonRenseigne'),
                  apres: entree.apres ?? t('fiche.nonRenseigne'),
                })}
              </span>
            </div>

            <div className="text-muted-foreground flex items-center gap-3 text-xs">
              <span>{dateFr(entree.dateEffet)}</span>
              {entree.dureeJours === null ? null : (
                <span>{t('historique.duree', { jours: entree.dureeJours })}</span>
              )}
              {entree.applique ? null : (
                <span className="border-border rounded-full border px-2 py-0.5">
                  {t('historique.aVenir')}
                </span>
              )}
              {entree.corrigee ? (
                <span className="border-border rounded-full border px-2 py-0.5">
                  {t('historique.corrigee')}
                </span>
              ) : null}
              {peutCorriger && !entree.corrigee ? (
                <Button type="button" variant="ghost" onClick={() => void corriger(entree.id)}>
                  {t('historique.corriger')}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Éléments
// ---------------------------------------------------------------------------

function Bloc({
  titre,
  children,
}: {
  titre: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4">
      <h2 className="text-sm font-semibold">{titre}</h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">{children}</dl>
    </section>
  );
}

/** Une donnée de fiche. Non renseignée, elle le dit plutôt que de disparaître. */
function Donnee({
  libelle,
  valeur,
}: {
  libelle: string;
  valeur: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('employes');

  return (
    <div>
      <dt className="text-muted-foreground text-xs">{libelle}</dt>
      <dd>{valeur === null || valeur === '' ? t('fiche.nonRenseigne') : valeur}</dd>
    </div>
  );
}
