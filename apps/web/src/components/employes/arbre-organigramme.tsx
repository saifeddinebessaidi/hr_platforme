'use client';

import {
  EMPLOYE_STATUTS,
  HAUTEUR_RANGEE_ARBRE,
  PERMISSIONS,
  RETRAIT_PAR_NIVEAU,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_PAS,
  PARAM_FILTRES_PERDUS,
  actionPourTouche,
  aplatirLArbre,
  bornerLeZoom,
  estSurLeChemin,
  fenetreRangees,
  type Arbre,
  type CheminHierarchique,
  type DepartementFiche,
  type EmployeStatut,
  type FicheAnnuaire,
  type NoeudArbre,
  type Paginated,
  type RangeeArbre,
} from '@hrp/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api';
import { ArbreCartes } from './arbre-cartes';
import { ExportOrganigramme } from './export-organigramme';

/**
 * Écran `EMP-ORG-002` — organigramme en arbre (HRP-050).
 *
 * **Le dépliage vit dans l'URL** (`CA-4`) : on quitte la vue, on y revient, et
 * les branches ouvertes le sont encore. C'est aussi ce qui rend une branche
 * partageable par un lien — « regarde cette équipe » tient alors en une URL.
 *
 * Le chargement est **par niveaux** : deux au départ, la suite à la demande.
 * Tout descendre d'un coup serait plus simple à écrire et intenable à deux
 * mille dossiers.
 *
 * **L'affichage est fenêtré** (`HRP-053`, CA-4) : l'arbre déplié est aplati
 * en une suite de rangées, et seules celles qui tiennent à l'écran — plus une
 * marge — existent dans le DOM. Les données arrivaient déjà par branches ;
 * c'est le *rendu* qui ne tenait pas à deux mille nœuds. L'aplatissement et
 * le calcul de la fenêtre vivent dans `@hrp/shared`, en fonctions pures, ce
 * qui permet de les mesurer sans navigateur.
 *
 * Conséquence assumée : la hiérarchie n'est plus portée par l'imbrication du
 * DOM mais par `aria-level` sur une liste plate. C'est le rôle `tree` de
 * l'ARIA, et il dit la même chose à une technologie d'assistance sans
 * demander deux mille éléments imbriqués au navigateur.
 *
 * **Un seul arrêt de tabulation** (`HRP-054`, `NFR-ACC-01`) : l'arbre se
 * parcourt aux flèches, selon le motif ARIA `tree`. Deux mille arrêts de
 * tabulation seraient conformes à la lettre et impraticables ; et avec le
 * fenêtrage, ils ne porteraient de toute façon que sur les rangées rendues.
 * La correspondance touche → geste vit dans `@hrp/shared`
 * (`actionPourTouche`), en fonction pure : c'est une table, elle s'éprouve
 * comme une table.
 */

const SEPARATEUR_OUVERTS = ',';

/** Hauteur de la zone de défilement de l'arbre. */
const HAUTEUR_VUE = 'min(70vh, 720px)';

export function ArbreOrganigramme(): React.JSX.Element {
  const t = useTranslations('organigramme');
  const tEmployes = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();
  const parametres = useSearchParams();
  const permissions = usePermissions();

  const ouverts = React.useMemo(
    () =>
      new Set(
        (parametres.get('ouverts') ?? '').split(SEPARATEUR_OUVERTS).filter((id) => id.length > 0),
      ),
    [parametres],
  );

  const departementId = parametres.get('departementId') ?? '';
  const cible = parametres.get('cible') ?? '';
  const zoom = bornerLeZoom(Number(parametres.get('zoom') ?? '100'));
  /**
   * Filtres partagés avec la vue tableau (`HRP-052`), sous les noms que la
   * table de correspondance donne à l'arbre : le manager y est une **racine**
   * et non un filtre, et la recherche vit dans l'URL pour que la bascule la
   * conserve et qu'un lien la restitue (`CA-3`, `CA-5`).
   */
  const racine = parametres.get('racine') ?? '';
  const statut = parametres.get('statut') ?? '';
  const rechercheUrl = parametres.get('recherche') ?? '';
  /**
   * Affichage : **cartes par défaut**, liste en alternative accessible
   * (`HRP-053`, `HRP-054`). Dans l'URL comme le zoom — c'est un regard, pas
   * une population : il ne traverse pas vers la vue tableau (`HRP-052`).
   */
  const affichage = parametres.get('affichage') === 'liste' ? 'liste' : 'cartes';

  const departements = useListe<DepartementFiche>('/departements', 0);

  /**
   * Deux sources, jamais les deux à la fois : l'arbre ordinaire, ou le chemin
   * d'une personne cherchée. Les mêler ferait un arbre à deux racines dont
   * l'une serait un fragment de l'autre.
   */
  const requeteArbre = React.useMemo(() => {
    const requete = new URLSearchParams();
    // `racine` l'emporte sur `departementId` : le serveur ignore le second
    // quand le premier est posé, et laisser les deux ferait croire à un
    // découpage qui n'a pas lieu.
    if (racine) requete.set('racine', racine);
    else if (departementId) requete.set('departementId', departementId);
    if (statut) requete.set('statut', statut);
    const chaine = requete.toString();
    return chaine === '' ? '/organigramme/arbre' : `/organigramme/arbre?${chaine}`;
  }, [racine, departementId, statut]);

  const arbre = useRessource<Arbre>(cible === '' ? requeteArbre : null, 0);
  const chemin = useRessource<CheminHierarchique>(
    cible === '' ? null : `/organigramme/chemin/${cible}`,
    0,
  );

  const [terme, setTerme] = React.useState(rechercheUrl);
  const [resultats, setResultats] = React.useState<FicheAnnuaire[] | null>(null);
  const [recherche, setRecherche] = React.useState(false);
  /** Branches chargées à la demande, par nœud déplié. */
  const [branches, setBranches] = React.useState<Record<string, NoeudArbre[]>>({});
  const [anomalies, setAnomalies] = React.useState<string[]>([]);
  /** Fratries dont on a demandé à voir tous les membres (`HRP-050`, CA-5). */
  const [fratriesEntieres, setFratriesEntieres] = React.useState<ReadonlySet<string>>(new Set());

  /**
   * Rangée active : le **seul** arrêt de tabulation de l'arbre (`HRP-054`).
   *
   * `clavier` dit si le focus doit suivre. Sans lui, l'arbre volerait le
   * focus au montage et à chaque rechargement de branche — on se retrouverait
   * arraché du champ de recherche en train d'être rempli.
   */
  const [actif, setActif] = React.useState(0);
  const clavier = React.useRef(false);

  /**
   * Mesure du conteneur et position du défilement.
   *
   * La hauteur est **mesurée** et non supposée : elle dépend de la fenêtre du
   * navigateur. Tant qu'elle vaut zéro — avant la première mise en page —
   * `fenetreRangees` rend tout : un écran vide se lirait comme une panne.
   */
  const conteneur = React.useRef<HTMLDivElement | null>(null);
  const [defilement, setDefilement] = React.useState(0);
  const [hauteurVisible, setHauteurVisible] = React.useState(0);

  /**
   * Une **ref de rappel** et non un effet au montage : l'arbre n'existe pas
   * encore au premier rendu — on affiche « chargement » —, et un effet
   * mesurerait un conteneur absent, puis ne reviendrait jamais. Le rappel,
   * lui, se déclenche à l'attachement.
   */
  const attacher = React.useCallback((element: HTMLDivElement | null): void => {
    conteneur.current = element;
    setHauteurVisible(element?.clientHeight ?? 0);
  }, []);

  React.useEffect(() => {
    const mesurer = (): void => {
      setHauteurVisible(conteneur.current?.clientHeight ?? 0);
    };
    window.addEventListener('resize', mesurer);
    return () => {
      window.removeEventListener('resize', mesurer);
    };
  }, []);

  /**
   * Pose le focus sur la rangée active, **une fois qu'elle est rendue**.
   *
   * L'effet s'exécute après le rendu, donc après que la fenêtre a bougé :
   * c'est ce qui permet au focus de suivre une flèche qui sort de l'écran.
   */
  React.useEffect(() => {
    if (!clavier.current) return;
    conteneur.current?.querySelector<HTMLElement>('[data-rangee-active="true"]')?.focus();
  });

  const poser = (modification: Record<string, string | null>): void => {
    const url = new URLSearchParams(parametres.toString());
    for (const [cle, valeur] of Object.entries(modification)) {
      if (valeur === null || valeur === '') url.delete(cle);
      else url.set(cle, valeur);
    }
    // Le signalement de la bascule (`HRP-052`, CA-4) décrit le geste qui vient
    // d'avoir lieu : il n'a plus d'objet dès qu'on retouche la sélection.
    url.delete(PARAM_FILTRES_PERDUS);
    router.replace(`?${url.toString()}`, { scroll: false });
  };

  /**
   * Changer la population regardée **invalide les branches déjà chargées** :
   * elles ont été descendues sous un autre filtre, et les réafficher
   * montrerait des collaborateurs que la sélection exclut.
   */
  const poserFiltre = (modification: Record<string, string | null>): void => {
    setBranches({});
    setAnomalies([]);
    setFratriesEntieres(new Set());
    poser({ cible: null, ouverts: null, ...modification });
  };

  /**
   * `CA-2` — les homonymes se désambiguïsent **avant** le dépliage.
   *
   * La recherche passe par l'annuaire : même source, même droit, et un seul
   * endroit où « chercher une personne » est défini.
   */
  const chercher = React.useCallback(async (valeur: string): Promise<void> => {
    if (valeur.trim().length === 0) return;
    setRecherche(true);
    try {
      const page = await apiFetch<Paginated<FicheAnnuaire>>(
        `/annuaire?recherche=${encodeURIComponent(valeur)}&pageSize=10`,
      );
      setResultats(page.items as FicheAnnuaire[]);
    } catch {
      setResultats([]);
    } finally {
      setRecherche(false);
    }
  }, []);

  /**
   * `CA-3` de `HRP-052` — une recherche venue de la vue tableau, ou d'un lien
   * partagé, s'applique **selon le mode de l'arbre** : elle ne filtre pas une
   * liste, elle propose les personnes à situer.
   *
   * L'effet suit le **paramètre d'URL**, pas la frappe : il ne se déclenche
   * donc pas à chaque lettre, et n'écrase jamais une saisie en cours.
   */
  const dernierCherche = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (rechercheUrl === '' || dernierCherche.current === rechercheUrl) return;
    dernierCherche.current = rechercheUrl;
    setTerme(rechercheUrl);
    void chercher(rechercheUrl);
  }, [rechercheUrl, chercher]);

  const basculer = async (noeud: NoeudArbre): Promise<void> => {
    const suivants = new Set(ouverts);

    if (suivants.has(noeud.id)) {
      suivants.delete(noeud.id);
    } else {
      suivants.add(noeud.id);
      // Chargé **une fois** : rouvrir une branche déjà vue ne doit pas
      // redemander au serveur ce qu'on a déjà.
      if (branches[noeud.id] === undefined) {
        try {
          // La branche se charge **sous le même filtre** que l'arbre : sans
          // cela, déplier rendrait des collaborateurs que la sélection exclut.
          const branche = await apiFetch<Arbre>(
            `/organigramme/arbre?racine=${noeud.id}${statut ? `&statut=${statut}` : ''}`,
          );
          setBranches((precedent) => ({
            ...precedent,
            [noeud.id]: branche.racines[0]?.enfants ?? [],
          }));
          if (branche.anomalies.length > 0) {
            setAnomalies((precedent) => [...new Set([...precedent, ...branche.anomalies])]);
          }
        } catch {
          // Une branche qui ne s'ouvre pas laisse l'arbre lisible : l'erreur
          // est visible par l'absence d'enfants, pas par un écran blanc.
          setBranches((precedent) => ({ ...precedent, [noeud.id]: [] }));
        }
      }
    }

    const liste = [...suivants].join(SEPARATEUR_OUVERTS);
    const url = new URLSearchParams(parametres.toString());
    if (liste) url.set('ouverts', liste);
    else url.delete('ouverts');
    router.replace(`?${url.toString()}`, { scroll: false });
  };

  const chargement = cible === '' ? arbre.chargement : chemin.chargement;
  const source = cible === '' ? arbre.valeur : chemin.valeur?.arbre;
  const erreur = cible === '' ? arbre.erreur : chemin.erreur;

  if (chargement) return <p role="status">{t('chargement')}</p>;
  if (erreur || !source) return <p role="alert">{tErreurs('INTERNAL_ERROR')}</p>;

  const surLeChemin = chemin.valeur?.chemin ?? [];
  // Les nœuds du chemin sont dépliés d'office (`CA-1`) : c'est tout l'objet
  // de la recherche — voir la position sans ouvrir branche par branche.
  const ouvertsEffectifs = new Set([...ouverts, ...surLeChemin]);
  const toutesAnomalies = [...new Set([...source.anomalies, ...anomalies])];

  // `HRP-053`, CA-4 — l'arbre déplié devient une liste, puis une fenêtre.
  const rangees = aplatirLArbre(source.racines, {
    ouverts: ouvertsEffectifs,
    branches,
    fratriesEntieres,
  });
  // La rangée grandit avec le zoom, sinon la fenêtre viserait à côté.
  const hauteurRangee = Math.round((HAUTEUR_RANGEE_ARBRE * zoom) / 100);
  const fenetre = fenetreRangees(rangees.length, defilement, hauteurVisible, hauteurRangee);
  const peutOuvrirLaFiche = permissions.has(PERMISSIONS.EMPLOYES_FICHE_CONSULTER);
  const nomsDepartements = new Map(departements.items.map((item) => [item.id, item.nom]));
  const toutMontrer = (parentId: string): void => {
    setFratriesEntieres((precedent) => new Set([...precedent, parentId]));
  };
  // Une branche repliée raccourcit la liste : l'index actif doit rester dedans.
  const indexActif = Math.min(actif, Math.max(0, rangees.length - 1));

  /**
   * Amène une rangée dans la fenêtre, puis lui donne le focus.
   *
   * Le fenêtrage impose cet ordre : une rangée hors de la fenêtre n'existe
   * pas dans le DOM, et lui demander le focus ne ferait rien. On déplace donc
   * la fenêtre d'abord, et l'effet qui suit pose le focus une fois rendue.
   */
  const allerA = (index: number): void => {
    clavier.current = true;
    setActif(index);

    const hauteurZone = conteneur.current?.clientHeight ?? hauteurVisible;
    if (hauteurZone <= 0) return;

    const haut = index * hauteurRangee;
    const cible =
      haut < defilement
        ? haut
        : haut + hauteurRangee > defilement + hauteurZone
          ? haut + hauteurRangee - hauteurZone
          : defilement;

    if (cible !== defilement) {
      setDefilement(cible);
      if (conteneur.current) conteneur.current.scrollTop = cible;
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1.5 sm:col-span-2 lg:col-span-2">
          <Label htmlFor="arbre-recherche">{t('recherche')}</Label>
          <div className="flex gap-2">
            <Input
              id="arbre-recherche"
              type="search"
              value={terme}
              onChange={(evenement) => setTerme(evenement.target.value)}
              onKeyDown={(evenement) => {
                if (evenement.key === 'Enter') poser({ recherche: terme });
              }}
            />
            <Button type="button" disabled={recherche} onClick={() => poser({ recherche: terme })}>
              {t('chercher')}
            </Button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="arbre-departement">{t('filtres.departement')}</Label>
          <select
            id="arbre-departement"
            className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm"
            value={departementId}
            onChange={(evenement) =>
              // Un découpage par département remplace une racine manager :
              // les deux sont des points d'entrée, et les cumuler n'a pas de
              // sens.
              poserFiltre({ departementId: evenement.target.value, racine: null })
            }
          >
            <option value="">{t('filtres.tous')}</option>
            {departements.items.map((departement) => (
              <option key={departement.id} value={departement.id}>
                {departement.nom}
              </option>
            ))}
          </select>
        </div>

        {/*
          `CA-1` de `HRP-052` — le statut s'applique de la même façon dans les
          deux vues ; il doit donc aussi être **visible** ici, sans quoi une
          sélection transposée s'appliquerait sans se montrer.
        */}
        <div className="space-y-1.5">
          <Label htmlFor="arbre-statut">{t('filtres.statut')}</Label>
          <select
            id="arbre-statut"
            className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm"
            value={statut}
            onChange={(evenement) => poserFiltre({ statut: evenement.target.value })}
          >
            <option value="">{t('filtres.enPoste')}</option>
            {EMPLOYE_STATUTS.map((valeur: EmployeStatut) => (
              <option key={valeur} value={valeur}>
                {tEmployes(`statuts.${valeur.toLowerCase()}`)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* `CA-5` — une recherche sans résultat le dit, et l'arbre ne bouge pas. */}
      {resultats !== null && resultats.length === 0 ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('aucunResultat')}
        </p>
      ) : null}

      {resultats !== null && resultats.length > 0 ? (
        <ul className="border-border space-y-1 rounded-md border p-3 text-sm">
          {resultats.map((resultat) => (
            <li key={resultat.id}>
              <button
                type="button"
                className="text-primary underline"
                onClick={() => {
                  setResultats(null);
                  poser({ cible: resultat.id, departementId: null });
                }}
              >
                {t('resultat', { nom: `${resultat.prenom} ${resultat.nom}` })}
              </button>
              <span className="text-muted-foreground">
                {t('desambiguisation', {
                  poste: resultat.poste,
                  departement:
                    departements.items.find((item) => item.id === resultat.departementId)?.nom ??
                    '—',
                })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {/* `CA-6` — borné des deux côtés : lisible en bas, vue d'ensemble en haut. */}
      <div className="flex items-center gap-2 text-sm">
        <Button
          type="button"
          variant="outline"
          disabled={zoom <= ZOOM_MIN}
          aria-label={t('zoomArriere')}
          onClick={() => poser({ zoom: String(bornerLeZoom(zoom - ZOOM_PAS)) })}
        >
          {t('zoomMoins')}
        </Button>
        <span aria-live="polite">{t('zoom', { valeur: zoom })}</span>
        <Button
          type="button"
          variant="outline"
          disabled={zoom >= ZOOM_MAX}
          aria-label={t('zoomAvant')}
          onClick={() => poser({ zoom: String(bornerLeZoom(zoom + ZOOM_PAS)) })}
        >
          {t('zoomPlus')}
        </Button>
        <div role="group" aria-label={t('affichage.libelle')} className="ml-2 flex gap-1">
          {(['cartes', 'liste'] as const).map((valeur) => (
            <Button
              key={valeur}
              type="button"
              variant={affichage === valeur ? 'default' : 'outline'}
              aria-pressed={affichage === valeur}
              onClick={() => poser({ affichage: valeur === 'cartes' ? null : valeur })}
            >
              {t(`affichage.${valeur}`)}
            </Button>
          ))}
        </div>
        {cible || racine ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => poserFiltre({ racine: null, departementId: null })}
          >
            {t('toutLArbre')}
          </Button>
        ) : null}
        {/* `HRP-128` — masquer n'est pas protéger : la route refuse en 403 (`HRP-031`). */}
        {permissions.has(PERMISSIONS.ORGANISATION_ORGANIGRAMME_EXPORTER) ? (
          <div className="ml-auto">
            <ExportOrganigramme racine={racine || null} />
          </div>
        ) : null}
      </div>

      {/*
        `CA-7` — une anomalie de données se dit. Un arbre amputé sans
        explication enverrait chercher un bogue d'affichage.
      */}
      {toutesAnomalies.length > 0 ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {t('anomalie', { nombre: toutesAnomalies.length })}
        </p>
      ) : null}

      {source.racines.length === 0 ? (
        <p>{t('arbreVide')}</p>
      ) : affichage === 'cartes' ? (
        <ArbreCartes
          racines={source.racines}
          ouverts={ouvertsEffectifs}
          branches={branches}
          fratriesEntieres={fratriesEntieres}
          onBasculer={basculer}
          onToutMontrer={toutMontrer}
          peutOuvrirLaFiche={peutOuvrirLaFiche}
          chemin={surLeChemin}
          cible={cible}
          zoom={zoom}
          departements={nomsDepartements}
          hauteur={HAUTEUR_VUE}
        />
      ) : (
        <div
          ref={attacher}
          onScroll={(evenement) => {
            setDefilement(evenement.currentTarget.scrollTop);
          }}
          style={{ height: HAUTEUR_VUE, overflowY: 'auto', fontSize: `${String(zoom)}%` }}
          className="border-border rounded-md border"
        >
          {/*
            Les deux cales portent la hauteur des rangées absentes : sans
            elles, la barre de défilement décrirait la fenêtre et non l'arbre,
            et sauterait à chaque rendu.
          */}
          <div style={{ height: fenetre.hauteurAvant }} aria-hidden="true" />
          {/* `RG-ORG-03` — plusieurs racines, côte à côte. */}
          <div
            role="tree"
            aria-label={t('titre')}
            onKeyDown={(evenement) => {
              const action = actionPourTouche(evenement.key, indexActif, rangees);
              if (action === null) return;
              // La touche a un sens ici : elle ne doit pas aussi faire défiler
              // la page ni valider un formulaire.
              evenement.preventDefault();

              switch (action.type) {
                case 'deplacer':
                  allerA(action.index);
                  break;
                case 'deplier':
                case 'replier': {
                  const rangee = rangees[indexActif];
                  if (rangee?.type === 'noeud') {
                    clavier.current = true;
                    void basculer(rangee.noeud);
                  }
                  break;
                }
                case 'ouvrir':
                  if (peutOuvrirLaFiche) router.push(`/employes/${action.id}`);
                  break;
                case 'voirLeReste':
                  clavier.current = true;
                  setFratriesEntieres((precedent) => new Set([...precedent, action.parentId]));
                  break;
              }
            }}
          >
            {rangees.slice(fenetre.debut, fenetre.fin).map((rangee, rang) => (
              <Rangee
                key={rangee.cle}
                rangee={rangee}
                hauteur={hauteurRangee}
                actif={fenetre.debut + rang === indexActif}
                onActiver={() => {
                  clavier.current = false;
                  setActif(fenetre.debut + rang);
                }}
                onBasculer={basculer}
                onToutMontrer={(parentId) => {
                  setFratriesEntieres((precedent) => new Set([...precedent, parentId]));
                }}
                peutOuvrirLaFiche={peutOuvrirLaFiche}
                chemin={surLeChemin}
                cible={cible}
              />
            ))}
          </div>
          <div style={{ height: fenetre.hauteurApres }} aria-hidden="true" />
        </div>
      )}
    </div>
  );
}

/**
 * Une rangée de l'arbre aplati.
 *
 * Elle ne descend plus : la hiérarchie est dite par `aria-level` et par le
 * retrait, et non par l'imbrication. C'est ce qui rend le fenêtrage possible
 * — un composant récursif rend forcément ses enfants, même hors écran.
 *
 * Hauteur **fixée par le style** : la fenêtre calcule la position de la
 * millième rangée sans l'avoir rendue, et une rangée qui déborderait
 * décalerait tout ce qui la suit.
 */
/**
 * Une rangée de l'arbre aplati.
 *
 * Elle ne descend plus : la hiérarchie est dite par `aria-level` et par le
 * retrait, et non par l'imbrication. C'est ce qui rend le fenêtrage possible
 * — un composant récursif rend forcément ses enfants, même hors écran.
 *
 * Hauteur **fixée par le style** : la fenêtre calcule la position de la
 * millième rangée sans l'avoir rendue, et une rangée qui déborderait
 * décalerait tout ce qui la suit.
 *
 * **La rangée est l'élément focalisable** (`HRP-054`), pas ce qu'elle
 * contient : le chevron et le lien en sortent (`tabIndex={-1}`) pour que
 * l'arbre n'ait qu'un arrêt de tabulation. Ils restent cliquables à la
 * souris ; au clavier, ce sont les flèches et Entrée qui agissent.
 *
 * Son **nom accessible est composé de son contenu** — nom, poste, nombre de
 * collaborateurs — ce que `CA-2` demande, complété par `aria-level` et
 * `aria-expanded` que le navigateur annonce seul.
 */
function Rangee({
  rangee,
  hauteur,
  actif,
  onActiver,
  onBasculer,
  onToutMontrer,
  peutOuvrirLaFiche,
  chemin,
  cible,
}: {
  rangee: RangeeArbre;
  hauteur: number;
  /** Rangée portant le focus, seule à être dans l'ordre de tabulation. */
  actif: boolean;
  onActiver: () => void;
  onBasculer: (noeud: NoeudArbre) => Promise<void>;
  onToutMontrer: (parentId: string) => void;
  peutOuvrirLaFiche: boolean;
  /** Chemin mis en évidence, vide hors recherche (`HRP-051`, CA-1). */
  chemin: readonly string[];
  /** Personne cherchée : le bout du chemin, distingué des autres. */
  cible: string;
}): React.JSX.Element {
  const t = useTranslations('organigramme');
  const retrait = rangee.profondeur * RETRAIT_PAR_NIVEAU;

  /** Commun aux deux formes de rangée : un seul arrêt de tabulation. */
  const focalisable = {
    tabIndex: actif ? 0 : -1,
    'data-rangee-active': actif,
    onFocus: onActiver,
    className:
      'focus-visible:ring-ring flex items-center outline-none focus-visible:ring-2 focus-visible:ring-offset-1',
  };

  if (rangee.type === 'reste') {
    return (
      <div
        role="treeitem"
        aria-level={rangee.profondeur + 1}
        {...focalisable}
        style={{ height: hauteur, paddingLeft: retrait + RETRAIT_PAR_NIVEAU }}
        onClick={() => {
          onToutMontrer(rangee.parentId);
        }}
      >
        <Button
          type="button"
          variant="ghost"
          tabIndex={-1}
          onClick={() => {
            onToutMontrer(rangee.parentId);
          }}
        >
          {t('voirLeReste', { nombre: rangee.nombre })}
        </Button>
      </div>
    );
  }

  const { noeud } = rangee;
  /** Un seul nœud de texte : le nom ne doit pas se briser en deux éléments. */
  const nomComplet = `${noeud.prenom} ${noeud.nom}`;
  const depliable = noeud.nombreEnfants > 0;
  const estCible = noeud.id === cible;
  const estSurLaChaine = !estCible && estSurLeChemin(noeud.id, chemin);

  return (
    <div
      role="treeitem"
      aria-level={rangee.profondeur + 1}
      aria-posinset={rangee.rang}
      aria-setsize={rangee.fratrie}
      /*
        `CA-2` — un nom **explicite** plutôt que composé du contenu : sans
        lui, le libellé du chevron entrerait dans l'annonce, et la rangée se
        lirait « Déplier l'équipe de X, X, Développeuse ». Le niveau et l'état
        déplié, eux, viennent des attributs ARIA.
      */
      aria-label={t('rangee', {
        nom: nomComplet,
        poste: noeud.poste,
        nombre: noeud.nombreEnfants,
      })}
      {...(depliable ? { 'aria-expanded': rangee.ouvert } : {})}
      {...(estCible ? { 'aria-current': 'true' as const } : {})}
      {...focalisable}
      style={{ height: hauteur, paddingLeft: retrait }}
    >
      <div
        className={
          estCible
            ? 'border-primary bg-primary/10 mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md border-2 px-3 py-1.5 text-sm'
            : estSurLaChaine
              ? 'border-primary/60 bg-muted/40 mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md border px-3 py-1.5 text-sm'
              : 'border-border mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md border px-3 py-1.5 text-sm'
        }
      >
        {depliable ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={t(rangee.ouvert ? 'replier' : 'deplier', { nom: nomComplet })}
            className="text-muted-foreground w-5 shrink-0"
            onClick={(evenement) => {
              evenement.stopPropagation();
              void onBasculer(noeud);
            }}
          >
            {rangee.ouvert ? '▾' : '▸'}
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden="true" />
        )}

        {/*
          `HRP-050`, CA-3 — cliquable seulement si la fiche s'ouvre. Un lien
          qui mène à un refus est pire qu'un nom non cliquable.
        */}
        {peutOuvrirLaFiche ? (
          <Link
            href={`/employes/${noeud.id}`}
            tabIndex={-1}
            className="text-primary truncate font-medium underline"
          >
            {nomComplet}
          </Link>
        ) : (
          <span className="truncate font-medium">{nomComplet}</span>
        )}

        <span className="text-muted-foreground truncate">{noeud.poste}</span>
        {depliable ? (
          <span className="text-muted-foreground shrink-0 text-xs">
            {t('collaborateurs', { nombre: noeud.nombreEnfants })}
          </span>
        ) : null}

        {/*
          `CA-5` — rien ne tient à la seule couleur. Le cadre distingue déjà
          la personne cherchée et son chemin ; un mot le dit aussi, pour qui
          ne voit pas la nuance ou ne voit pas l'écran.
        */}
        {estCible ? (
          <span className="border-primary text-primary shrink-0 rounded-full border px-2 text-xs">
            {t('marqueurCible')}
          </span>
        ) : null}
        {estSurLaChaine ? <span className="sr-only">{t('marqueurChemin')}</span> : null}
      </div>
    </div>
  );
}
