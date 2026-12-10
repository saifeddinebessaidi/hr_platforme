'use client';

import {
  BASES_PRIME,
  EMPLOYE_STATUTS,
  NOM_POLITIQUE_MAX,
  PERMISSIONS,
  POPULATION_PRIME_PAR_DEFAUT,
  REFUS_POLITIQUE_PRIME,
  SEUIL_JUSTIFICATION_PAR_DEFAUT,
  TAUX_CIBLE_MAX,
  TYPES_PLAFOND,
  type BasePrime,
  type DepartementFiche,
  type EmployeStatut,
  type EnregistrerPolitiquePrimeInput,
  type GradeFiche,
  type PolitiquePrime,
  type PopulationPrime,
  type SiteFiche,
  type TypePlafond,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Bareme } from '@/components/primes/bareme';
import { PanneauSimulation } from '@/components/primes/simulation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api';
import { formatNumber } from '@/lib/format';

/**
 * Écran `REW-POL-001` — politique de primes (`HRP-118`, `EXI-PRI-01`).
 *
 * Cinq décisions portent cet écran.
 *
 * **La lecture seule a trois causes, un seul rendu et trois messages**
 * (`HRP-070`, `HRP-077`, `HRP-082`, `HRP-109`, `HRP-113`, promesse tenue une
 * septième fois) : une politique **utilisée** appelle « créez une nouvelle
 * version », une politique **archivée** n'appelle rien, et un **droit
 * manquant** ne propose rien non plus — dire qu'une porte existe quand on ne
 * peut pas l'ouvrir n'aide personne. Ce ne sont pas trois écrans : ce sont
 * les mêmes champs, désactivés.
 *
 * **Le contrôle du barème et le refus sont le même calcul** (`Bareme`,
 * `etatBareme`) : `CA-2` est tenu avant la tentative d'enregistrement parce
 * que l'écran exécute la fonction du serveur, et non une règle rejouée
 * (`HRP-076`, `HRP-082`, `HRP-107`).
 *
 * **Une politique neuve ne naît pas vide** (`HRP-077`, même argument) : elle
 * part d'un barème complet qu'on ajuste — partir d'une page blanche est le
 * meilleur moyen de ne jamais commencer, et ici une page blanche est en plus
 * un barème troué que `CA-3` refuse.
 *
 * **Le compteur d'éligibles vient du serveur** (`CA-6`) : `populationCouvre`
 * y décide, et la recopier au navigateur aurait fait une seconde définition
 * de l'éligibilité — celle qu'on aurait lue au moment de valider la
 * politique (`RG-REP-01`, `HRP-095`).
 *
 * **Publier reste `POST :id/statut`** (écart assumé avec
 * `POST :id/publier`) : `HRP-117` a livré une bascule qui porte la mise en
 * service **et** le retrait, et un second chemin d'écriture aurait fini par
 * ne plus vérifier le barème de la même façon (`HRP-062`, `HRP-086`,
 * `HRP-089`, même refus). Renommer un chemin livré et inscrit dans la suite
 * de sécurité n'ouvre rien (`HRP-079`).
 */
export function PolitiquesPrime(): React.JSX.Element {
  const t = useTranslations('politiquePrime');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const [selection, setSelection] = React.useState<string | null>(null);
  const liste = useListe<PolitiquePrime>('/primes/politiques', version);

  const politique = liste.items.find((item) => item.id === selection) ?? null;
  const creation = selection === NOUVELLE;

  if (liste.erreur) return <p role="alert">{tErreurs(liste.erreur)}</p>;
  if (liste.chargement) return <p>{t('chargement')}</p>;

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t('catalogue')}</h2>

        {liste.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('catalogueVide')}</p>
        ) : (
          <ul className="space-y-1">
            {liste.items.map((item) => (
              <li key={item.id}>
                <Button
                  type="button"
                  variant={item.id === selection ? 'secondary' : 'ghost'}
                  onClick={() => {
                    setSelection(item.id);
                  }}
                >
                  {t('ligne', {
                    nom: item.nom,
                    version: item.version,
                    statut: t(`statuts.${item.statut.toLowerCase()}`),
                  })}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {peutConfigurer ? (
          <Button
            type="button"
            onClick={() => {
              setSelection(NOUVELLE);
            }}
          >
            {t('nouvelle')}
          </Button>
        ) : null}
      </section>

      {politique === null && !creation ? null : (
        <Formulaire
          key={`${selection ?? ''}#${String(version)}`}
          politique={politique}
          peutConfigurer={peutConfigurer}
          onEnregistre={(id) => {
            setSelection(id);
            setVersion((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

/** Le sélecteur d'une politique qui n'existe pas encore. */
const NOUVELLE = 'nouvelle';

/**
 * La population **telle qu'on la saisit**, par opposition à
 * `PopulationPrime`, qui est la forme lue.
 *
 * Les deux portent les mêmes champs ; seule la mutabilité des listes change,
 * et c'est le contrat d'écriture qui fait foi ici — le prendre sur le
 * contrat de lecture aurait obligé à recopier chaque tableau à chaque
 * frappe.
 */
type PopulationSaisie = EnregistrerPolitiquePrimeInput['population'];

/**
 * Le formulaire proprement dit, en trois sections : éligibilité, formule et
 * barème, plafonds — plus le panneau de simulation.
 *
 * Son état naît d'une **clé de remontage** et non d'un effet de
 * synchronisation (`HRP-039`, même règle) : un effet aurait écrasé la saisie
 * en cours au premier rechargement de la liste.
 */
function Formulaire({
  politique,
  peutConfigurer,
  onEnregistre,
}: {
  politique: PolitiquePrime | null;
  peutConfigurer: boolean;
  onEnregistre: (id: string) => void;
}): React.JSX.Element {
  const t = useTranslations('politiquePrime');
  const tStatuts = useTranslations('employes.statuts');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutLireStructure = permissions.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER);

  const [etat, setEtat] = React.useState<EnregistrerPolitiquePrimeInput>(
    politique === null ? politiqueNeuve(t('nomParDefaut')) : depuisLaFiche(politique),
  );
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const departements = useListe<DepartementFiche>(peutLireStructure ? '/departements' : null, 0);
  const grades = useListe<GradeFiche>(peutLireStructure ? '/grades' : null, 0);
  const sites = useListe<SiteFiche>(peutLireStructure ? '/sites' : null, 0);

  const eligibles = useEligibles(etat.population, peutConfigurer);

  /*
   * `CA-3` — trois causes, un seul rendu, trois messages. L'ordre compte :
   * « utilisée » propose un geste, « archivée » n'en propose pas, et le
   * droit manquant ne dit rien d'une porte qu'on ne peut pas ouvrir.
   */
  const motifLectureSeule = !peutConfigurer
    ? 'sansDroit'
    : politique === null
      ? null
      : politique.utilisee
        ? 'utilisee'
        : politique.statut === 'ARCHIVEE'
          ? 'archivee'
          : null;
  const lectureSeule = motifLectureSeule !== null;

  const modifier = (champs: Partial<EnregistrerPolitiquePrimeInput>): void => {
    setEtat((precedent) => ({ ...precedent, ...champs }));
  };

  const modifierPopulation = (champs: Partial<PopulationSaisie>): void => {
    setEtat((precedent) => ({ ...precedent, population: { ...precedent.population, ...champs } }));
  };

  const enregistrer = (evenement: React.FormEvent): void => {
    evenement.preventDefault();
    setErreur(null);
    setEnCours(true);

    const chemin = politique === null ? '/primes/politiques' : `/primes/politiques/${politique.id}`;
    apiFetch<PolitiquePrime>(chemin, { method: politique === null ? 'POST' : 'PUT', body: etat })
      .then((creee) => {
        onEnregistre(creee.id);
      })
      .catch((cause: unknown) => {
        setErreur(refus(cause));
      })
      .finally(() => setEnCours(false));
  };

  /** `CA-3` — le geste de remplacement, nommé par le refus de `HRP-117`. */
  const versionner = (): void => {
    if (politique === null) return;
    setErreur(null);
    setEnCours(true);
    apiFetch<PolitiquePrime>(`/primes/politiques/${politique.id}/versions`, {
      method: 'POST',
      body: etat,
    })
      .then((creee) => {
        onEnregistre(creee.id);
      })
      .catch((cause: unknown) => {
        setErreur(refus(cause));
      })
      .finally(() => setEnCours(false));
  };

  const changerStatut = (statut: 'ACTIVE' | 'ARCHIVEE'): void => {
    if (politique === null) return;
    setErreur(null);
    setEnCours(true);
    apiFetch<PolitiquePrime>(`/primes/politiques/${politique.id}/statut`, {
      method: 'POST',
      body: { statut },
    })
      .then((modifiee) => {
        onEnregistre(modifiee.id);
      })
      .catch((cause: unknown) => {
        setErreur(refus(cause));
      })
      .finally(() => setEnCours(false));
  };

  const desactive = lectureSeule || enCours;

  return (
    <form className="space-y-8" onSubmit={enregistrer}>
      {motifLectureSeule === null ? null : (
        <p className="border-border bg-muted/40 rounded-md border p-3 text-sm">
          {t(`lectureSeule.${motifLectureSeule}`)}
        </p>
      )}

      <FormField id="nom" label={t('nom')}>
        <Input
          maxLength={NOM_POLITIQUE_MAX}
          disabled={desactive}
          value={etat.nom}
          onChange={(evenement) => {
            modifier({ nom: evenement.target.value });
          }}
        />
      </FormField>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('eligibilite.titre')}</h2>
        <p className="text-muted-foreground text-sm">{t('eligibilite.explication')}</p>

        {/* `CA-6` — le compteur vient du serveur, et se tait tant qu'il n'a
            pas répondu plutôt que d'afficher un zéro qui n'a rien compté. */}
        <p className="text-sm" aria-live="polite">
          {eligibles === null
            ? t('eligibilite.comptage')
            : t('eligibilite.effectif', { effectif: formatNumber(eligibles) })}
        </p>

        <Multiselection
          legende={t('eligibilite.departements')}
          aide={t('eligibilite.listeVide')}
          options={departements.items.map((item) => ({ id: item.id, libelle: item.nom }))}
          choisis={etat.population.departementIds}
          disabled={desactive}
          onChange={(departementIds) => {
            modifierPopulation({ departementIds });
          }}
        />

        <Multiselection
          legende={t('eligibilite.grades')}
          aide={t('eligibilite.listeVide')}
          options={grades.items.map((item) => ({ id: item.id, libelle: item.nom }))}
          choisis={etat.population.gradeIds}
          disabled={desactive}
          onChange={(gradeIds) => {
            modifierPopulation({ gradeIds });
          }}
        />

        <Multiselection
          legende={t('eligibilite.sites')}
          aide={t('eligibilite.listeVide')}
          options={sites.items.map((item) => ({ id: item.id, libelle: item.nom }))}
          choisis={etat.population.siteIds}
          disabled={desactive}
          onChange={(siteIds) => {
            modifierPopulation({ siteIds });
          }}
        />

        <FormField
          id="ancienneteMinMois"
          label={t('eligibilite.anciennete')}
          hint={t('eligibilite.ancienneteAide')}
        >
          <Input
            type="number"
            min={0}
            max={600}
            disabled={desactive}
            value={etat.population.ancienneteMinMois}
            onChange={(evenement) => {
              modifierPopulation({ ancienneteMinMois: Number(evenement.target.value) });
            }}
          />
        </FormField>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('eligibilite.statuts')}</legend>
          <p className="text-muted-foreground text-sm">{t('eligibilite.statutsAide')}</p>
          {EMPLOYE_STATUTS.map((statut) => (
            <Case
              key={statut}
              id={`statut-${statut}`}
              label={tStatuts(statut.toLowerCase())}
              disabled={desactive}
              checked={etat.population.statuts.includes(statut)}
              onChange={(coche) => {
                modifierPopulation({
                  statuts: basculer(etat.population.statuts, statut, coche),
                });
              }}
            />
          ))}
        </fieldset>
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('formule.titre')}</h2>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('formule.base')}</legend>
          {BASES_PRIME.map((base) => (
            <Case
              key={base}
              id={`base-${base}`}
              label={t(`formule.bases.${base.toLowerCase()}`)}
              disabled={desactive}
              checked={etat.base === base}
              onChange={() => {
                modifier({
                  base,
                  // La base et sa valeur ne voyagent pas l'une sans l'autre
                  // (`HRP-117`, `CA-1`) : changer de base pose ou retire le
                  // forfait du même geste, plutôt que de laisser un champ
                  // que le serveur refusera.
                  montantFixe: base === 'MONTANT_FIXE' ? (etat.montantFixe ?? 0) : null,
                });
              }}
            />
          ))}
        </fieldset>

        {etat.base === 'MONTANT_FIXE' ? (
          <FormField
            id="montantFixe"
            label={t('formule.montantFixe')}
            hint={t('formule.montantFixeAide')}
          >
            <Input
              type="number"
              min={0}
              step={1}
              disabled={desactive}
              value={(etat.montantFixe ?? 0) / 100}
              onChange={(evenement) => {
                modifier({ montantFixe: Math.round(Number(evenement.target.value) * 100) });
              }}
            />
          </FormField>
        ) : null}

        <FormField id="tauxCible" label={t('formule.taux')} hint={t('formule.tauxAide')}>
          <Input
            type="number"
            min={0}
            max={TAUX_CIBLE_MAX / 100}
            step={0.5}
            disabled={desactive}
            value={etat.tauxCible / 100}
            onChange={(evenement) => {
              modifier({ tauxCible: Math.round(Number(evenement.target.value) * 100) });
            }}
          />
        </FormField>

        <h3 className="text-base font-semibold">{t('bareme.titre')}</h3>
        <p className="text-muted-foreground text-sm">{t('bareme.explication')}</p>
        <Bareme
          tranches={etat.tranches}
          lectureSeule={desactive}
          onChange={(tranches) => {
            modifier({ tranches: [...tranches] });
          }}
        />
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t('plafond.titre')}</h2>
        <p className="text-muted-foreground text-sm">{t('plafond.explication')}</p>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('plafond.type')}</legend>
          {TYPES_PLAFOND.map((type) => (
            <Case
              key={type}
              id={`plafond-${type}`}
              label={t(`plafond.types.${type.toLowerCase()}`)}
              disabled={desactive}
              checked={etat.typePlafond === type}
              onChange={() => {
                modifier({ typePlafond: type, plafond: 0 });
              }}
            />
          ))}
        </fieldset>

        <FormField
          id="plafond"
          label={
            etat.typePlafond === 'MONTANT' ? t('plafond.enMontant') : t('plafond.enPourcentage')
          }
          hint={t('plafond.aide')}
        >
          <Input
            type="number"
            min={0}
            step={etat.typePlafond === 'MONTANT' ? 1 : 0.5}
            disabled={desactive}
            value={etat.plafond / 100}
            onChange={(evenement) => {
              modifier({ plafond: Math.round(Number(evenement.target.value) * 100) });
            }}
          />
        </FormField>
      </section>

      {/* `HRP-121`, `CA-2` — la tolérance d'écart vit sur la politique : c'est
          elle qui dit ce qu'est un écart acceptable, comme elle dit la base
          et le plafond. */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t('justification.titre')}</h2>
        <FormField
          id="seuilJustification"
          label={t('justification.seuil')}
          hint={t('justification.aide')}
        >
          <Input
            type="number"
            min={0}
            max={100}
            step={1}
            disabled={desactive}
            value={etat.seuilJustification / 100}
            onChange={(evenement) => {
              modifier({
                seuilJustification: Math.round(Number(evenement.target.value) * 100),
              });
            }}
          />
        </FormField>
      </section>

      {erreur !== null ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur in MESSAGES_REFUS ? t(MESSAGES_REFUS[erreur] as string) : tErreurs(erreur)}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {peutConfigurer && !lectureSeule ? (
          <Button type="submit" disabled={enCours}>
            {t('enregistrer')}
          </Button>
        ) : null}

        {/* `CA-3` — la lecture seule d'une politique **utilisée** propose le
            geste de remplacement ; celle d'une archivée n'en propose aucun. */}
        {peutConfigurer && politique !== null && politique.utilisee ? (
          <Button type="button" variant="secondary" disabled={enCours} onClick={versionner}>
            {t('versionner')}
          </Button>
        ) : null}

        {peutConfigurer && politique !== null && politique.statut === 'BROUILLON' ? (
          <Button
            type="button"
            variant="secondary"
            disabled={enCours}
            onClick={() => {
              changerStatut('ACTIVE');
            }}
          >
            {t('activer')}
          </Button>
        ) : null}

        {peutConfigurer && politique !== null && politique.statut !== 'ARCHIVEE' ? (
          <Button
            type="button"
            variant="ghost"
            disabled={enCours}
            onClick={() => {
              changerStatut('ARCHIVEE');
            }}
          >
            {t('archiver')}
          </Button>
        ) : null}
      </div>

      <PanneauSimulation contenu={contenuSeul(etat)} peutSimuler={peutConfigurer} />
    </form>
  );
}

/**
 * `CA-6` — le nombre d'employés couverts par la population saisie.
 *
 * **Au serveur, et différé** : chaque frappe sur l'ancienneté minimale ne
 * doit pas devenir un appel (`HRP-107`, même refus d'une requête par
 * frappe). Il rend `null` tant qu'aucune réponse n'est arrivée — zéro
 * aurait décrit un comptage qui n'a pas eu lieu (`HRP-083`).
 */
function useEligibles(population: PopulationPrime, actif: boolean): number | null {
  const [effectif, setEffectif] = React.useState<number | null>(null);
  const clef = JSON.stringify(population);

  React.useEffect(() => {
    if (!actif) return;
    const controleur = new AbortController();
    const minuteur = setTimeout(() => {
      apiFetch<{ eligibles: number }>('/primes/politiques/population', {
        method: 'POST',
        body: JSON.parse(clef) as PopulationPrime,
        signal: controleur.signal,
      })
        .then((reponse) => {
          setEffectif(reponse.eligibles);
        })
        .catch(() => {
          // Un comptage indisponible se tait : il nuance une saisie, il ne
          // la bloque pas (`HRP-069`, une carte en échec n'emporte pas
          // l'écran).
          setEffectif(null);
        });
    }, 400);

    return () => {
      clearTimeout(minuteur);
      controleur.abort();
    };
  }, [clef, actif]);

  return effectif;
}

/** Les refus de `HRP-117` que cet écran sait dire en toutes lettres. */
const MESSAGES_REFUS: Record<string, string> = {
  [REFUS_POLITIQUE_PRIME.BAREME_RECOUVREMENT]: 'bareme.refusRecouvrement',
  [REFUS_POLITIQUE_PRIME.BAREME_TROU]: 'bareme.refusTrou',
  [REFUS_POLITIQUE_PRIME.BAREME_VIDE]: 'bareme.refusVide',
  [REFUS_POLITIQUE_PRIME.POLITIQUE_UTILISEE]: 'lectureSeule.utilisee',
  [REFUS_POLITIQUE_PRIME.POLITIQUE_ARCHIVEE]: 'lectureSeule.archivee',
  [REFUS_POLITIQUE_PRIME.BASE_INCOHERENTE]: 'formule.refusBase',
};

function refus(cause: unknown): string {
  return cause instanceof ApiError ? (cause.details?.[0]?.rule ?? cause.code) : 'INTERNAL_ERROR';
}

/** La politique neuve : un barème complet qu'on ajuste (`HRP-077`). */
function politiqueNeuve(nom: string): EnregistrerPolitiquePrimeInput {
  return {
    nom,
    population: {
      departementIds: [],
      gradeIds: [],
      siteIds: [],
      ancienneteMinMois: POPULATION_PRIME_PAR_DEFAUT.ancienneteMinMois,
      // Une politique neuve vise les personnes **en poste** : la laisser
      // ouverte à tous les statuts aurait recommandé une prime à un dossier
      // encore en pré-embauche ou déjà parti (`HRP-078`, même écart).
      statuts: ['ACTIVE'],
    },
    base: 'SALAIRE_ELIGIBLE' satisfies BasePrime,
    montantFixe: null,
    tauxCible: 1000,
    typePlafond: 'POURCENTAGE_BASE' satisfies TypePlafond,
    plafond: 2000,
    seuilJustification: SEUIL_JUSTIFICATION_PAR_DEFAUT,
    tranches: [
      { scoreMin: 0, scoreMax: 5000, multiplicateur: 0 },
      { scoreMin: 5000, scoreMax: 7000, multiplicateur: 1000 },
      { scoreMin: 7000, scoreMax: 9000, multiplicateur: 1200 },
      { scoreMin: 9000, scoreMax: 10000, multiplicateur: 1300 },
    ],
  };
}

function depuisLaFiche(politique: PolitiquePrime): EnregistrerPolitiquePrimeInput {
  return {
    nom: politique.nom,
    population: {
      departementIds: [...politique.population.departementIds],
      gradeIds: [...politique.population.gradeIds],
      siteIds: [...politique.population.siteIds],
      ancienneteMinMois: politique.population.ancienneteMinMois,
      statuts: [...politique.population.statuts],
    },
    base: politique.base,
    montantFixe: politique.montantFixe,
    tauxCible: politique.tauxCible,
    typePlafond: politique.typePlafond,
    plafond: politique.plafond,
    seuilJustification: politique.seuilJustification,
    tranches: politique.tranches.map((tranche) => ({ ...tranche })),
  };
}

/** Ce que la simulation prend : le contenu, sans le nom (`HRP-118`). */
function contenuSeul(etat: EnregistrerPolitiquePrimeInput) {
  const { nom: _nom, ...contenu } = etat;
  return contenu;
}

function basculer(
  statuts: readonly EmployeStatut[],
  statut: EmployeStatut,
  coche: boolean,
): EmployeStatut[] {
  if (coche) return statuts.includes(statut) ? [...statuts] : [...statuts, statut];
  return statuts.filter((candidat) => candidat !== statut);
}

/**
 * Une sélection multiple en cases à cocher.
 *
 * **Une liste vide veut dire « tout le monde »** (`HRP-117`) : la mention le
 * dit sous la légende, parce qu'un ensemble de cases décochées se lit
 * naturellement comme « personne », et que c'est l'inverse.
 */
function Multiselection({
  legende,
  aide,
  options,
  choisis,
  disabled,
  onChange,
}: {
  legende: string;
  aide: string;
  options: readonly { id: string; libelle: string }[];
  choisis: readonly string[];
  disabled: boolean;
  onChange: (choisis: string[]) => void;
}): React.JSX.Element {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{legende}</legend>
      <p className="text-muted-foreground text-sm">{aide}</p>
      {options.map((option) => (
        <Case
          key={option.id}
          id={`option-${option.id}`}
          label={option.libelle}
          disabled={disabled}
          checked={choisis.includes(option.id)}
          onChange={(coche) => {
            onChange(
              coche
                ? [...choisis, option.id]
                : choisis.filter((candidat) => candidat !== option.id),
            );
          }}
        />
      ))}
    </fieldset>
  );
}

/** Une case à cocher avec son libellé et sa mention (`HRP-113`, reprise). */
function Case({
  id,
  label,
  hint,
  disabled,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  disabled: boolean;
  checked: boolean;
  onChange: (coche: boolean) => void;
}): React.JSX.Element {
  const aide = hint === undefined ? undefined : `${id}-aide`;

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="checkbox"
          className="size-4"
          disabled={disabled}
          checked={checked}
          aria-describedby={aide}
          onChange={(evenement) => {
            onChange(evenement.target.checked);
          }}
        />
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
      </div>
      {hint === undefined ? null : (
        <p id={aide} className="text-muted-foreground ml-6 text-sm">
          {hint}
        </p>
      )}
    </div>
  );
}
