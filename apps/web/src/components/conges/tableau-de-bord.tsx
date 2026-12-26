'use client';

import {
  PERMISSIONS,
  type CalendrierEquipe,
  type DemandeEnAttente,
  type DepartementFiche,
  type SiteFiche,
} from '@hrp/shared';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { CalendrierEquipeVue } from '@/components/conges/calendrier-equipe';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Select } from '@/components/ui/select';
import { decalerMois } from '@/lib/calendrier';
import { dateFr, moisFr } from '@/lib/format';
import { enQuantite } from './commun';

/**
 * Tableau de bord des congés — écran `LEA-DSH-001` (HRP-065).
 *
 * Trois zones et une seule question : **qui manque, quand, et qu'est-ce qui
 * attend une décision ?**
 *
 * **L'état vit dans l'URL** — mois, département, site. Un calendrier dont le
 * mois n'est pas dans le lien ne se partage pas (« regarde la semaine du
 * 15 »), ne survit pas à la touche « précédent », et se recharge sur le mois
 * courant au premier rafraîchissement. Même règle que l'annuaire (`HRP-041`)
 * et l'organigramme (`HRP-051`).
 *
 * **Deux requêtes et non une.** La file et le calendrier ne changent pas au
 * même rythme : passer au mois suivant ne doit pas relire une file qui n'a
 * pas bougé. C'est l'inverse de `LEA-REQ-002` (`HRP-062`), où le contexte
 * d'une décision devait arriver d'un bloc — on n'y décidait pas à l'aveugle,
 * ici on regarde.
 *
 * **La projection est celle du serveur.** Le type de chaque absence est
 * affiché parce que `EXI-CON-05` le réserve au manager et aux RH, et que
 * l'endpoint qui le porte exige `conges.demande.valider` : l'écran n'a aucune
 * règle de visibilité à appliquer, et c'est voulu — un champ masqué à
 * l'affichage mais présent dans la réponse est à un onglet réseau de
 * distance (`HRP-040`).
 */
export function TableauDeBordConges(): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();
  const chemin = usePathname();
  const parametres = useSearchParams();

  const mois = parametres.get('mois') ?? '';
  const departementId = parametres.get('departementId') ?? '';
  const siteId = parametres.get('siteId') ?? '';

  const requete = new URLSearchParams();
  if (mois) requete.set('mois', mois);
  if (departementId) requete.set('departementId', departementId);
  if (siteId) requete.set('siteId', siteId);
  const suffixe = requete.toString();

  const file = useListe<DemandeEnAttente>('/conges/demandes/a-valider', 0);
  const calendrier = useRessource<CalendrierEquipe>(
    `/conges/calendrier${suffixe ? `?${suffixe}` : ''}`,
    0,
  );

  /*
   * Les référentiels de filtrage (`CA-3`).
   *
   * Ils ne sont **pas chargés sans le droit de les lire** : une requête
   * refusée pour meubler un `select` laisse un 403 dans le journal du
   * serveur, qui est censé signaler autre chose. C'est la même précaution
   * que la file du valideur dans « Mes demandes » (`HRP-062`).
   */
  const droits = usePermissions();
  const litLaStructure = droits.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER);
  const departements = useListe<DepartementFiche>(litLaStructure ? '/departements' : null, 0);
  const sites = useListe<SiteFiche>(litLaStructure ? '/sites' : null, 0);

  /** Écrit l'état dans l'URL : un lien, pas une mémoire de composant. */
  function naviguer(modifications: Record<string, string>): void {
    const suivants = new URLSearchParams(parametres.toString());
    for (const [cle, valeur] of Object.entries(modifications)) {
      if (valeur) suivants.set(cle, valeur);
      else suivants.delete(cle);
    }
    const chaine = suivants.toString();
    router.push(chaine ? `${chemin}?${chaine}` : chemin);
  }

  const moisAffiche = calendrier.valeur?.mois ?? mois;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t('tableauDeBord.titre')}</h1>

      {/* --------------------------------------------------------------- */}
      {/* Zone 1 — les demandes à traiter (CA-1)                           */}
      {/* --------------------------------------------------------------- */}
      <section aria-labelledby="file-titre" className="space-y-2">
        <h2 id="file-titre" className="text-sm font-semibold">
          {t('tableauDeBord.sections.file')}
        </h2>

        {file.chargement ? <p role="status">{t('tableauDeBord.chargement')}</p> : null}

        {!file.chargement && file.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('tableauDeBord.fileVide')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('tableauDeBord.colonnes.demandeur')}</TableHead>
                <TableHead>{t('mesDemandes.colonnes.type')}</TableHead>
                <TableHead>{t('mesDemandes.colonnes.periode')}</TableHead>
                <TableHead>{t('mesDemandes.colonnes.jours')}</TableHead>
                <TableHead>{t('tableauDeBord.colonnes.attente')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {file.items.map((demande) => (
                <TableRow key={demande.id}>
                  <TableCell>
                    <Link className="underline" href={`/conges/${demande.id}`}>
                      {demande.nom}
                    </Link>
                  </TableCell>
                  <TableCell>{demande.typeLibelle}</TableCell>
                  <TableCell>
                    {t('mesDemandes.periode', {
                      debut: dateFr(demande.debut),
                      fin: dateFr(demande.fin),
                    })}
                  </TableCell>
                  <TableCell>{enQuantite(demande)}</TableCell>
                  <TableCell>
                    {/* `CA-1` — le retard porte un **mot**, pas une teinte :
                        une pastille rouge seule ne se lit pas. */}
                    {t('tableauDeBord.attente', { jours: demande.joursDAttente })}
                    {demande.retard === 'AUCUN' ? null : (
                      <span className="text-destructive ml-2 text-xs font-semibold">
                        {t(`tableauDeBord.retards.${demande.retard.toLowerCase()}`)}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {/* --------------------------------------------------------------- */}
      {/* Zone 2 — le calendrier (CA-2, CA-3, CA-4, CA-6, CA-7)            */}
      {/* --------------------------------------------------------------- */}
      <div className="flex flex-wrap items-end gap-3">
        <label className="block text-sm">
          <span className="text-muted-foreground block text-xs">
            {t('tableauDeBord.filtres.mois')}
          </span>
          <Select
            className="mt-1 w-48"
            value={moisAffiche}
            onChange={(evenement) => naviguer({ mois: evenement.target.value })}
          >
            {moisAutour(moisAffiche).map((valeur) => (
              <option key={valeur} value={valeur}>
                {moisFr(valeur)}
              </option>
            ))}
          </Select>
        </label>

        {/* `CA-3` — les filtres existent pour qui a un périmètre à resserrer.
            Un manager n'a qu'une équipe : la liste lui revient vide, et le
            filtre disparaît plutôt que de proposer un choix sans effet. */}
        {departements.items.length > 1 ? (
          <label className="block text-sm">
            <span className="text-muted-foreground block text-xs">
              {t('tableauDeBord.filtres.departement')}
            </span>
            <Select
              className="mt-1 w-auto"
              value={departementId}
              onChange={(evenement) => naviguer({ departementId: evenement.target.value })}
            >
              <option value="">{t('tableauDeBord.filtres.tous')}</option>
              {departements.items.map((departement) => (
                <option key={departement.id} value={departement.id}>
                  {departement.nom}
                </option>
              ))}
            </Select>
          </label>
        ) : null}

        {sites.items.length > 1 ? (
          <label className="block text-sm">
            <span className="text-muted-foreground block text-xs">
              {t('tableauDeBord.filtres.site')}
            </span>
            <Select
              className="mt-1 w-auto"
              value={siteId}
              onChange={(evenement) => naviguer({ siteId: evenement.target.value })}
            >
              <option value="">{t('tableauDeBord.filtres.tous')}</option>
              {sites.items.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.nom}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
      </div>

      {calendrier.chargement ? <p role="status">{t('tableauDeBord.chargement')}</p> : null}

      {!calendrier.chargement && !calendrier.valeur ? (
        // `CA-5` — un périmètre qu'on n'a pas se dit, il ne s'affiche pas en
        // calendrier vide : une grille vide se lirait « personne n'y prend
        // de congés », ce qui est une information, et fausse.
        <p role="alert" className="text-destructive text-sm">
          {calendrier.erreur === 'NOT_FOUND'
            ? t('tableauDeBord.perimetreInconnu')
            : tErreurs(calendrier.erreur ?? 'INTERNAL_ERROR')}
        </p>
      ) : null}

      {calendrier.valeur ? (
        <>
          <CalendrierEquipeVue calendrier={calendrier.valeur} />

          {/* ----------------------------------------------------------- */}
          {/* Zone 3 — les indicateurs                                     */}
          {/* ----------------------------------------------------------- */}
          <section aria-labelledby="indicateurs-titre" className="space-y-2">
            <h2 id="indicateurs-titre" className="text-sm font-semibold">
              {t('tableauDeBord.sections.indicateurs')}
            </h2>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <Indicateur
                libelle={t('tableauDeBord.indicateurs.effectif')}
                valeur={String(calendrier.valeur.effectif)}
              />
              <Indicateur
                libelle={t('tableauDeBord.indicateurs.joursTendus')}
                valeur={String(calendrier.valeur.jours.filter((jour) => jour.tendu).length)}
              />
              <Indicateur
                libelle={t('tableauDeBord.indicateurs.enRetard')}
                valeur={String(file.items.filter((demande) => demande.retard !== 'AUCUN').length)}
              />
            </dl>
          </section>
        </>
      ) : null}
    </div>
  );
}

function Indicateur({ libelle, valeur }: { libelle: string; valeur: string }): React.JSX.Element {
  return (
    <div className="border-border-soft bg-card shadow-card rounded-xl border p-4">
      <dt className="text-muted-foreground text-xs">{libelle}</dt>
      <dd className="text-lg font-semibold">{valeur}</dd>
    </div>
  );
}

/** Un an avant et après le mois affiché, qui reste donc toujours dans la liste. */
function moisAutour(mois: string): string[] {
  return Array.from({ length: 25 }, (_, rang) => decalerMois(`${mois}-01`, rang - 12).slice(0, 7));
}
