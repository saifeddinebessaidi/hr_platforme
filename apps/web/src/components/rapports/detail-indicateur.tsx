'use client';

import {
  PAGE_SIZE_DEFAULT,
  PERMISSIONS,
  nomFichierExport,
  valeurRecomposable,
  type CodeIndicateur,
  type CompositionIndicateur,
  type DepartementFiche,
  type ResultatIndicateur,
  type SiteFiche,
} from '@hrp/shared';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource, type EtatRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiError, apiTelecharger } from '@/lib/api';
import { Champ, Definition, Selecteur, Serie, anneeCourante, formater } from './commun';
import { dateFr } from '@/lib/format';

/**
 * Écran `REP-DET-001` — détail et export d'un indicateur (`HRP-097`,
 * `EXI-REP-03`).
 *
 * Six décisions le portent.
 *
 * **Le détail n'est pas un autre chiffre, c'est le même vu de plus près.**
 * Il emprunte la même porte, la même période et le même périmètre que la
 * carte dont on vient (`HRP-096`) — tout voyage dans le lien —, et il lit le
 * chiffre au même endpoint. Un écran qui aurait rappelé la valeur « pour
 * mémoire » en aurait fait une copie, et c'est la copie qu'on aurait citée.
 *
 * **La composition est le point du ticket** : « quels départs composent ce
 * turnover » est la question qu'on pose en réunion de direction, et un
 * tableau de bord qui ne sait pas y répondre fait douter de tous ses
 * chiffres. Les lignes viennent donc du serveur, sous le périmètre (`CA-8`)
 * et sous le seuil (`CA-6`), paginées.
 *
 * **Le masquage n'est pas re-décidé ici** : l'écran lit le drapeau `masque`
 * que le serveur a posé (`HRP-095`) et **ne demande pas** une composition
 * qu'il sait refusée. Recalculer le seuil au navigateur aurait été la
 * seconde règle, celle qui finit par ne plus dire la même chose ; et
 * demander pour afficher un 409 aurait laissé dans les journaux un refus
 * censé signaler autre chose (`HRP-065`, même précaution).
 *
 * **L'export est un geste, pas un lien** : il porte une permission distincte
 * (`rapports.rh.exporter`, `HRP-042`) et un bouton absent est une réponse
 * suffisante — nommer une porte qu'on ne peut pas ouvrir n'aide personne
 * (`HRP-077`, `HRP-064`). Il reprend les **filtres de l'écran et jamais la
 * page en cours** (`HRP-042`) : on emporte le rapport, pas ce qu'on regarde.
 *
 * **Un total qui n'est pas la valeur se dit.** Pour un indicateur dont
 * l'unité n'est pas un comptage — un taux, une moyenne —, le nombre de
 * lignes n'est pas le chiffre : la mention le nomme plutôt que de laisser
 * comparer deux nombres qui ne mesurent pas la même chose (`HRP-071`,
 * `HRP-084` : ce qui nuance un chiffre voyage avec lui).
 *
 * **Le retour au tableau de bord emporte les filtres**, sans quoi la touche
 * « précédent » serait le seul chemin de retour qui ne perde pas la période.
 */
export function DetailIndicateur({ code }: { code: CodeIndicateur }): React.JSX.Element {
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
  const page = Number(parametres.get('page') ?? '1');
  // Origine du lien, liste fermée : l'accueil embarque les mêmes cartes.
  const depuisAccueil = parametres.get('depuis') === 'accueil';

  // La porte empruntée **est** le périmètre (`HRP-095`) : rien à filtrer ici.
  const porte = droits.has(PERMISSIONS.RAPPORTS_RH_CONSULTER) ? '/rapports' : '/rapports/equipe';

  const filtres = new URLSearchParams({ debut, fin });
  if (departementId) filtres.set('departementId', departementId);
  if (siteId) filtres.set('siteId', siteId);

  const indicateur = useRessource<ResultatIndicateur>(
    `${porte}/indicateurs/${code}?${filtres.toString()}`,
    0,
  );

  const lignes = new URLSearchParams(filtres);
  lignes.set('page', String(page));
  lignes.set('pageSize', String(PAGE_SIZE_DEFAULT));

  /*
   * `CA-6` — on ne demande pas ce que le serveur refusera. Le drapeau vient
   * de lui, il n'est pas recalculé ici.
   */
  const masque = indicateur.valeur?.compositionMasquee ?? false;
  const composition = useRessource<CompositionIndicateur>(
    indicateur.valeur && !masque
      ? `${porte}/indicateurs/${code}/composition?${lignes.toString()}`
      : null,
    0,
  );

  const litLaStructure = droits.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER);
  const departements = useListe<DepartementFiche>(litLaStructure ? '/departements' : null, 0);
  const sites = useListe<SiteFiche>(litLaStructure ? '/sites' : null, 0);

  const [exportEnCours, setExportEnCours] = React.useState(false);
  const [erreurExport, setErreurExport] = React.useState<string | null>(null);

  function naviguer(modifications: Record<string, string>): void {
    const suivants = new URLSearchParams(parametres.toString());
    suivants.set('debut', debut);
    suivants.set('fin', fin);
    for (const [cle, valeur] of Object.entries(modifications)) {
      if (valeur) suivants.set(cle, valeur);
      else suivants.delete(cle);
    }
    // Changer de période remet à la première page : rester sur la septième
    // d'une composition qui n'en a plus que deux se lit comme une panne.
    if (modifications.page === undefined) suivants.delete('page');
    router.push(`${chemin}?${suivants.toString()}`);
  }

  /** L'export reprend **les filtres de l'écran**, jamais la page en cours. */
  async function exporter(): Promise<void> {
    setExportEnCours(true);
    setErreurExport(null);
    try {
      await apiTelecharger(
        `/rapports/indicateurs/${code}/export?${filtres.toString()}`,
        nomFichierExport(code),
      );
    } catch (cause) {
      setErreurExport(tErreurs(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR'));
    } finally {
      setExportEnCours(false);
    }
  }

  return (
    <div className="space-y-6">
      <p className="text-sm">
        <Link
          className="underline"
          href={depuisAccueil ? '/tableau-de-bord' : `/rapports?${filtres.toString()}`}
        >
          {depuisAccueil ? t('retourAccueil') : t('retour')}
        </Link>
      </p>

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

      {indicateur.chargement ? <p role="status">{t('chargement')}</p> : null}
      {indicateur.erreur ? <p role="alert">{tErreurs(indicateur.erreur)}</p> : null}

      {indicateur.valeur ? (
        <>
          <section
            aria-labelledby="rapport-titre"
            className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-5"
          >
            <h1 id="rapport-titre" className="text-2xl font-semibold tracking-tight">
              {indicateur.valeur.libelle}
            </h1>
            <p className="text-muted-foreground text-sm">
              {t('entete', {
                debut: dateFr(debut),
                fin: dateFr(fin),
                population: indicateur.valeur.population,
              })}
            </p>
            <p className="text-3xl font-semibold">
              {indicateur.valeur.masque ? (
                <span className="text-muted-foreground text-sm font-normal">{t('masque')}</span>
              ) : (
                formater(indicateur.valeur.valeur, indicateur.valeur.unite, t)
              )}
            </p>

            {indicateur.valeur.forme === 'SERIE' ? <Serie indicateur={indicateur.valeur} /> : null}

            <Definition indicateur={indicateur.valeur} ouvert />

            {droits.has(PERMISSIONS.RAPPORTS_RH_EXPORTER) ? (
              <p className="pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={exportEnCours}
                  onClick={() => void exporter()}
                >
                  {exportEnCours ? t('exportEnCours') : t('exporter')}
                </Button>
              </p>
            ) : null}
            {erreurExport ? <p role="alert">{erreurExport}</p> : null}
          </section>

          <Composition
            code={code}
            masque={masque}
            etat={composition}
            page={page}
            allerA={(suivante) => naviguer({ page: String(suivante) })}
          />
        </>
      ) : null}
    </div>
  );
}

/** Une case de la table : une date se lit « 25/12/2026 », un vide « — ». */
function lisible(valeur: string | number | null | undefined, date: boolean): string {
  if (valeur === null || valeur === undefined || valeur === '') return '—';
  return date ? String(valeur).slice(0, 10).split('-').reverse().join('/') : String(valeur);
}

/**
 * Les enregistrements qui composent le chiffre (`CA-2`).
 *
 * Les **colonnes viennent du serveur** avec leurs en-têtes : celles qu'une
 * permission ferme ne sont pas vides, elles sont absentes (`HRP-040`,
 * `HRP-042`), et l'écran n'a donc rien à décider de ce qui sort.
 */
function Composition({
  code,
  masque,
  etat,
  page,
  allerA,
}: {
  code: CodeIndicateur;
  masque: boolean;
  etat: EtatRessource<CompositionIndicateur>;
  page: number;
  allerA: (page: number) => void;
}): React.JSX.Element {
  const t = useTranslations('rapports');
  const tErreurs = useTranslations('erreurs');

  if (masque) {
    return (
      <section
        aria-labelledby="composition-titre"
        className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-5"
      >
        <h2 id="composition-titre" className="text-base font-semibold">
          {t('composition.titre')}
        </h2>
        <p>{t('composition.masquee')}</p>
      </section>
    );
  }

  const valeur = etat.valeur;
  const dernierePage = valeur ? Math.max(1, Math.ceil(valeur.total / valeur.pageSize)) : 1;

  return (
    <section
      aria-labelledby="composition-titre"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-5"
    >
      <h2 id="composition-titre" className="text-base font-semibold">
        {t('composition.titre')}
      </h2>

      {etat.chargement ? <p role="status">{t('composition.chargement')}</p> : null}
      {etat.erreur ? <p role="alert">{tErreurs(etat.erreur)}</p> : null}

      {valeur ? (
        <>
          <p className="text-muted-foreground text-sm">
            {t('composition.total', { total: valeur.total, ligne: valeur.libelleLigne })}
            {/* Un total qui n'est pas le chiffre se dit (`HRP-083`). */}
            {valeurRecomposable(code) ? '' : ` · ${t('composition.nonRecomposable')}`}
          </p>

          <div className="border-border-soft relative overflow-x-auto rounded-lg border">
            <Table>
              <TableCaption className="sr-only">
                {t('composition.legende', { indicateur: valeur.libelle })}
              </TableCaption>
              <TableHeader>
                <TableRow>
                  {valeur.colonnes.map((colonne) => (
                    <TableHead key={colonne.cle} className="whitespace-nowrap">
                      {colonne.entete}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {valeur.items.map((ligne) => (
                  <TableRow key={ligne.id}>
                    {valeur.colonnes.map((colonne) => (
                      <TableCell key={colonne.cle} className="whitespace-nowrap">
                        {lisible(ligne.valeurs[colonne.cle], colonne.format === 'DATE')}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {valeur.items.length === 0 ? <p>{t('composition.vide')}</p> : null}

          <div className="flex items-center gap-4 text-sm">
            <Button
              type="button"
              variant="outline"
              disabled={page <= 1}
              onClick={() => allerA(page - 1)}
            >
              {t('composition.precedente')}
            </Button>
            <span>{t('composition.page', { page, total: dernierePage })}</span>
            <Button
              type="button"
              variant="outline"
              disabled={page >= dernierePage}
              onClick={() => allerA(page + 1)}
            >
              {t('composition.suivante')}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}
