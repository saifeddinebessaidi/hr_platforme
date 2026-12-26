'use client';

import {
  PERMISSIONS,
  type DepartementFiche,
  type ResultatIndicateur,
  type SiteFiche,
  type TableauDeBord,
} from '@hrp/shared';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { dateFr } from '@/lib/format';
import { Champ, Definition, Selecteur, Serie, anneeCourante, formater } from './commun';
import { SyntheseRapports } from './synthese';

/**
 * Écran `REP-DSH-001` — tableau de bord analytique RH (HRP-096,
 * `EXI-REP-01`).
 *
 * Six décisions le portent.
 *
 * **L'écran ne calcule rien, et ne range rien.** Sections, libellés,
 * définitions, formules et masquage viennent du serveur (`HRP-095`) : un
 * chiffre recomposé ici serait la seconde définition que `RG-REP-01` existe
 * pour empêcher, et c'est celle-là qu'on lirait au moment de décider.
 *
 * **La porte est choisie par les droits, pas par un rôle** : qui détient
 * `rapports.rh.consulter` lit l'entreprise, qui ne détient que
 * `rapports.equipe.consulter` lit son équipe. Les deux routes rendent le
 * même contrat (`HRP-095`), si bien que l'écran n'a qu'un rendu.
 *
 * **L'état vit dans l'URL** — période et périmètre (`HRP-041`, `HRP-051`,
 * `HRP-065`). Un tableau de bord dont la période n'est pas dans le lien ne
 * se partage pas, ne survit pas à la touche « précédent », et se recharge
 * sur autre chose au premier rafraîchissement.
 *
 * **Un graphique est doublé d'une table, et c'est la table qui est annoncée**
 * (`CA-8`, `HRP-054`, `HRP-094`) : le dessin est `aria-hidden`, il ne porte
 * que des couleurs de thème — jamais une valeur en dur —, et tout ce qu'il
 * montre se lit ligne à ligne en dessous.
 *
 * **La définition s'ouvre sans quitter l'écran** (`CA-2`) : un `<details>`
 * natif, qui se replie, s'imprime et s'annonce sans qu'on ait à écrire le
 * moindre comportement.
 *
 * **Une valeur masquée dit pourquoi** (`CA-7`) : « — » seul se lit comme une
 * panne (`HRP-069`), et la mention nomme le seuil plutôt que de laisser
 * croire à une absence de données.
 */
export function TableauDeBordRapports(): React.JSX.Element {
  const t = useTranslations('rapports');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();
  const chemin = usePathname();
  const parametres = useSearchParams();
  const droits = usePermissions();

  const defaut = React.useMemo(() => anneeCourante(), []);
  const debut = parametres.get('debut') ?? defaut.debut;
  const fin = parametres.get('fin') ?? defaut.fin;
  const departementId = parametres.get('departementId') ?? '';
  const siteId = parametres.get('siteId') ?? '';

  // La porte empruntée **est** le périmètre (`HRP-095`) : rien à filtrer ici.
  const porte = droits.has(PERMISSIONS.RAPPORTS_RH_CONSULTER) ? '/rapports' : '/rapports/equipe';

  const requete = new URLSearchParams({ debut, fin });
  if (departementId) requete.set('departementId', departementId);
  if (siteId) requete.set('siteId', siteId);

  const bord = useRessource<TableauDeBord>(`${porte}/tableau-de-bord?${requete.toString()}`, 0);

  /*
   * Les référentiels du filtre : **pas chargés sans le droit de les lire**
   * (`HRP-065`, même précaution). Une requête refusée pour meubler un
   * `select` laisse un 403 dans le journal, qui est censé signaler autre
   * chose — et un manager n'a de toute façon qu'un périmètre.
   */
  const litLaStructure = droits.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER);
  const departements = useListe<DepartementFiche>(litLaStructure ? '/departements' : null, 0);
  const sites = useListe<SiteFiche>(litLaStructure ? '/sites' : null, 0);

  function naviguer(modifications: Record<string, string>): void {
    const suivants = new URLSearchParams(parametres.toString());
    suivants.set('debut', debut);
    suivants.set('fin', fin);
    for (const [cle, valeur] of Object.entries(modifications)) {
      if (valeur) suivants.set(cle, valeur);
      else suivants.delete(cle);
    }
    router.push(`${chemin}?${suivants.toString()}`);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        {/* `HRP-129` — le prolongement du tableau de bord, sans entrée de menu. */}
        <div className="flex flex-wrap gap-4">
          {/* `HRP-132` — le générateur, ouvert aux deux portes. */}
          <Link href="/rapports/composes" className="text-sm underline">
            {t('generateur.lien')}
          </Link>
          {droits.has(PERMISSIONS.RAPPORTS_PLANIFICATION_GERER) ? (
            <Link href="/rapports/planifications" className="text-sm underline">
              {t('planifications.lien')}
            </Link>
          ) : null}
        </div>
      </div>

      <section aria-labelledby="rapports-filtres-titre" className="space-y-2">
        <h2 id="rapports-filtres-titre" className="sr-only">
          {t('filtres.titre')}
        </h2>
        <div className="flex flex-wrap gap-4">
          <Champ
            id="rapports-debut"
            label={t('filtres.debut')}
            type="date"
            valeur={debut}
            changer={(valeur) => naviguer({ debut: valeur })}
          />
          <Champ
            id="rapports-fin"
            label={t('filtres.fin')}
            type="date"
            valeur={fin}
            changer={(valeur) => naviguer({ fin: valeur })}
          />
          {litLaStructure ? (
            <>
              <Selecteur
                id="rapports-departement"
                label={t('filtres.departement')}
                valeur={departementId}
                options={departements.items.map((d) => ({ id: d.id, nom: d.nom }))}
                tous={t('filtres.tousDepartements')}
                changer={(valeur) => naviguer({ departementId: valeur })}
              />
              <Selecteur
                id="rapports-site"
                label={t('filtres.site')}
                valeur={siteId}
                options={sites.items.map((s) => ({ id: s.id, nom: s.nom }))}
                tous={t('filtres.tousSites')}
                changer={(valeur) => naviguer({ siteId: valeur })}
              />
            </>
          ) : null}
        </div>
      </section>

      {bord.chargement ? <p role="status">{t('chargement')}</p> : null}
      {bord.erreur ? <p role="alert">{tErreurs(bord.erreur)}</p> : null}

      {/* `HRP-131`, `CA-9` — la synthèse est un panneau à part : son échec
          ne touche pas aux chiffres, qui se chargent sans elle. */}
      <SyntheseRapports
        key={`${porte}?${requete.toString()}`}
        porte={porte}
        selecteur={{
          debut,
          fin,
          ...(departementId ? { departementId } : {}),
          ...(siteId ? { siteId } : {}),
        }}
      />

      {bord.valeur ? <Sections bord={bord.valeur} /> : null}
    </div>
  );
}

function Sections({ bord }: { bord: TableauDeBord }): React.JSX.Element {
  const t = useTranslations('rapports');

  return (
    <div className="space-y-8">
      <p className="text-muted-foreground text-sm">
        {t('entete', {
          debut: dateFr(bord.periode.debut),
          fin: dateFr(bord.periode.fin),
          population: bord.population,
        })}
        {/* Le périmètre appliqué se dit : un tableau resserré sans un mot se
            lirait comme un tableau d'entreprise. */}
        {bord.perimetre.departement ? ` · ${bord.perimetre.departement.nom}` : ''}
        {bord.perimetre.site ? ` · ${bord.perimetre.site.nom}` : ''}
      </p>

      {bord.sections.map((section) => (
        <section
          key={section.code}
          aria-labelledby={`section-${section.code}`}
          className="space-y-3"
        >
          <h2 id={`section-${section.code}`} className="text-base font-semibold">
            {section.libelle}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {section.indicateurs.map((indicateur) => (
              <Carte key={indicateur.code} indicateur={indicateur} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/**
 * Une carte : son chiffre, sa définition repliée, et le lien vers son détail.
 *
 * `CA-5` — le détail est un **lien** et non un bouton : il se copie, s'ouvre
 * dans un onglet, se met en favori (`HRP-052`, même arbitrage), et il
 * emporte la période et le périmètre pour que le détail parle du même
 * chiffre.
 */
function Carte({ indicateur }: { indicateur: ResultatIndicateur }): React.JSX.Element {
  const t = useTranslations('rapports');
  const parametres = useSearchParams();

  return (
    <article
      id={`indicateur-${indicateur.code}`}
      // `HRP-131`, `CA-2` — la cible des références d'une synthèse.
      tabIndex={-1}
      className="border-border-soft bg-card shadow-card scroll-mt-4 rounded-xl border p-4"
    >
      <h3 className="text-sm font-semibold">
        <Link
          className="hover:underline"
          href={`/rapports/${indicateur.code}?${parametres.toString()}`}
        >
          {indicateur.libelle}
        </Link>
      </h3>

      <p className="py-2 text-2xl font-semibold">
        {indicateur.masque ? (
          <span className="text-muted-foreground text-sm font-normal">{t('masque')}</span>
        ) : (
          formater(indicateur.valeur, indicateur.unite, t)
        )}
      </p>

      {indicateur.forme === 'SERIE' ? <Serie indicateur={indicateur} /> : null}

      <Definition indicateur={indicateur} />
    </article>
  );
}
