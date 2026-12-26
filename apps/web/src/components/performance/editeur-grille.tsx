'use client';

import {
  PERMISSIONS,
  etatPonderations,
  type CritereInput,
  type EchelleLue,
  type ModeleFiche,
  type PasEchelle,
  valeursDeLEchelle,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { SelecteurAjout } from '@/components/common/selecteur-ajout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ApiError, apiFetch } from '@/lib/api';
import { ApercuGrille } from './apercu-grille';
import { formatNumber } from '@/lib/format';

/**
 * Grilles d'évaluation — écran `PERF-TPL-001` (HRP-077, `EXI-PER-01`).
 *
 * Quatre décisions le structurent.
 *
 * **Le total s'affiche en direct, et c'est le même calcul que le refus**
 * (`CA-1`). `etatPonderations` sert l'indicateur et la publication
 * (`HRP-076`) : deux calculs séparés auraient fini par se contredire —
 * l'indicateur annonçant « il reste 0 » devant un bouton qui refuse.
 *
 * **La lecture seule a deux causes et un seul rendu** (`CA-3`, `CA-6`) : une
 * grille en service ne se modifie plus, et un utilisateur sans droit de
 * configuration ne modifie rien. Les deux ferment les champs ; seul le
 * **message** diffère, parce que l'un appelle « créez une nouvelle version »
 * et l'autre ne propose rien du tout — dire qu'une porte existe quand on ne
 * peut pas l'ouvrir n'aide personne.
 *
 * **Le réordonnancement se fait au clavier** (`CA-5`), par deux boutons et
 * non par glisser-déposer. La bibliothèque qu'il aurait fallu n'est pas
 * installable hors ligne, et surtout un glisser-déposer sans équivalent
 * clavier est inutilisable pour qui n'a pas de souris (`HRP-054`, même
 * règle). Les boutons sont l'équivalent clavier ; le glisser-déposer
 * viendra par-dessus, s'il vient.
 *
 * **L'aperçu est le composant de saisie, désactivé** (`CA-2`) : un aperçu
 * écrit à part aurait montré une grille que personne n'évalue ainsi, ce qui
 * est le défaut qu'un aperçu existe pour éviter.
 */
export function EditeurGrilles(): React.JSX.Element {
  const t = useTranslations('evaluations');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const grilles = useListe<ModeleFiche>('/performance/modeles', version);
  const [choisie, setChoisie] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);

  const recharger = React.useCallback(() => {
    setVersion((precedente) => precedente + 1);
  }, []);

  if (grilles.chargement) return <p role="status">{t('chargement')}</p>;
  if (grilles.erreur) return <p role="alert">{tErreurs(grilles.erreur)}</p>;

  const courante =
    grilles.items.find((grille) => grille.id === choisie) ?? grilles.items[0] ?? null;

  return (
    <div className="space-y-6">
      {message ? (
        <p role="status" className="text-sm font-medium">
          {message}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {grilles.items.map((grille) => (
          <Button
            key={grille.id}
            variant={grille.id === courante?.id ? 'default' : 'outline'}
            onClick={() => setChoisie(grille.id)}
          >
            {grille.nom} — {t(`statuts.${grille.statut.toLowerCase()}`)}
          </Button>
        ))}
      </div>

      {courante === null ? (
        <p className="text-muted-foreground text-sm">{t('aucune')}</p>
      ) : (
        <Grille
          key={`${courante.id}#${String(version)}`}
          grille={courante}
          peutConfigurer={peutConfigurer}
          recharger={recharger}
          annoncer={setMessage}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Une grille
// ---------------------------------------------------------------------------

function Grille({
  grille,
  peutConfigurer,
  recharger,
  annoncer,
}: {
  grille: ModeleFiche;
  peutConfigurer: boolean;
  recharger: () => void;
  annoncer: (message: string | null) => void;
}): React.JSX.Element {
  const t = useTranslations('evaluations');
  const tErreurs = useTranslations('erreurs');

  /*
   * `CA-3` et `CA-6` — deux causes, un seul rendu, deux messages. Une grille
   * en service propose une issue ; un manque de droit n'en propose aucune,
   * parce que dire qu'une porte existe quand on ne peut pas l'ouvrir n'aide
   * personne.
   */
  const fige = grille.utilise || grille.statut === 'ARCHIVE';
  const lectureSeule = fige || !peutConfigurer;
  const explication = fige
    ? grille.statut === 'ARCHIVE'
      ? t('archivee')
      : // `HRP-080`, `CA-2` — la campagne est **nommée** : « une campagne
        // lancée » laisse chercher laquelle parmi douze, et c'est la
        // première chose qu'on demande avant de créer une version.
        t('lectureSeule', {
          campagnes: grille.campagnesBloquantes.map((campagne) => campagne.nom).join(', '),
          nombre: grille.campagnesBloquantes.length,
        })
    : peutConfigurer
      ? null
      : t('lectureSeuleDroit');

  const [nom, setNom] = React.useState(grille.nom);
  const [echelle, setEchelle] = React.useState<EchelleLue>(grille.echelle);
  const [criteres, setCriteres] = React.useState<CritereInput[]>(
    grille.criteres.map((critere) => ({
      libelle: critere.libelle,
      consigne: critere.consigne,
      ponderation: critere.ponderation,
      ordre: critere.ordre,
      obligatoire: critere.obligatoire,
      exclusionAutorisee: critere.exclusionAutorisee,
    })),
  );
  const [apercu, setApercu] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);

  // `CA-1` — le total vient de la fonction que la publication utilisera.
  const etat = etatPonderations(criteres);

  const agir = async (appel: () => Promise<unknown>, succes: string): Promise<void> => {
    setErreur(null);
    annoncer(null);
    try {
      await appel();
      annoncer(succes);
      recharger();
    } catch (cause) {
      setErreur(traduire(cause, t, tErreurs));
    }
  };

  const deplacer = (index: number, pas: number): void => {
    const cible = index + pas;
    if (cible < 0 || cible >= criteres.length) return;

    const copie = [...criteres];
    const [retire] = copie.splice(index, 1);
    if (retire) copie.splice(cible, 0, retire);
    // L'ordre voyage dans `ordre` et non dans la position du tableau : c'est
    // lui que la base porte, et le formulaire d'évaluation le suivra (`CA-5`).
    setCriteres(copie.map((critere, rang) => ({ ...critere, ordre: rang })));
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {grille.nom} — {t('version', { version: grille.version })}
        </h2>
        <span className="text-muted-foreground text-sm">
          {t(`statuts.${grille.statut.toLowerCase()}`)}
        </span>
      </header>

      {explication ? (
        <p className="text-muted-foreground border-border rounded-md border px-3 py-2 text-sm">
          {explication}
        </p>
      ) : null}

      {erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur}
        </p>
      ) : null}

      <FormField id="grille-nom" label={t('champs.nom')} required>
        <Input
          value={nom}
          readOnly={lectureSeule}
          onChange={(evenement) => setNom(evenement.target.value)}
        />
      </FormField>

      <Echelle echelle={echelle} lectureSeule={lectureSeule} changer={setEchelle} />

      <Criteres
        criteres={criteres}
        lectureSeule={lectureSeule}
        changer={setCriteres}
        deplacer={deplacer}
      />

      {/* `CA-1` — le total et l'écart, en direct. */}
      <p role="status" className="text-sm font-medium">
        {t('total', { total: formatNumber(etat.total / 100) })}
        {' — '}
        {etat.complet
          ? t('totalComplet')
          : etat.ecart < 0
            ? t('ecartManque', { ecart: formatNumber(-etat.ecart / 100) })
            : t('ecartDepasse', { ecart: formatNumber(etat.ecart / 100) })}
      </p>

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setApercu((ouvert) => !ouvert)}>
          {apercu ? t('fermerApercu') : t('apercu')}
        </Button>

        {lectureSeule ? null : (
          <>
            <Button
              onClick={() =>
                void agir(
                  () =>
                    apiFetch(`/performance/modeles/${grille.id}`, {
                      method: 'PATCH',
                      body: { nom, echelle, criteres },
                    }),
                  t('enregistre'),
                )
              }
            >
              {t('enregistrer')}
            </Button>

            {grille.statut === 'BROUILLON' ? (
              <Button
                variant="secondary"
                onClick={() =>
                  void agir(
                    () => apiFetch(`/performance/modeles/${grille.id}/publier`, { method: 'POST' }),
                    t('publiee'),
                  )
                }
              >
                {t('publier')}
              </Button>
            ) : null}
          </>
        )}

        {/* `CA-3` — la seule issue d'une grille en service. */}
        {peutConfigurer && grille.utilise ? (
          <Button
            variant="secondary"
            onClick={() =>
              void agir(
                () => apiFetch(`/performance/modeles/${grille.id}/versions`, { method: 'POST' }),
                t('enregistre'),
              )
            }
          >
            {t('nouvelleVersion')}
          </Button>
        ) : null}

        {/* `CA-7` — partir d'une grille existante plutôt que d'une page vide. */}
        {peutConfigurer ? (
          <Button
            variant="ghost"
            onClick={() =>
              void agir(
                () =>
                  apiFetch(`/performance/modeles/${grille.id}/dupliquer`, {
                    method: 'POST',
                    body: { nom: `${grille.nom} (copie)` },
                  }),
                t('enregistre'),
              )
            }
          >
            {t('dupliquer')}
          </Button>
        ) : null}
      </div>

      {apercu ? (
        <section
          aria-labelledby="apercu-titre"
          className="border-border-soft bg-card shadow-card rounded-xl border p-4"
        >
          <h3 id="apercu-titre" className="mb-3 text-sm font-semibold">
            {t('apercuTitre')}
          </h3>
          <ApercuGrille echelle={echelle} criteres={criteres} />
        </section>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// L'échelle — CA-4
// ---------------------------------------------------------------------------

function Echelle({
  echelle,
  lectureSeule,
  changer,
}: {
  echelle: EchelleLue;
  lectureSeule: boolean;
  changer: (echelle: EchelleLue) => void;
}): React.JSX.Element {
  const t = useTranslations('evaluations');

  return (
    <fieldset className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4">
      <legend className="px-1 text-sm font-semibold">{t('paliers')}</legend>

      <div className="grid gap-4 md:grid-cols-3">
        <FormField id="echelle-min" label={t('champs.echelleMin')} required>
          <Input
            type="number"
            value={String(echelle.minimum)}
            readOnly={lectureSeule}
            onChange={(evenement) =>
              changer({ ...echelle, minimum: Number(evenement.target.value) })
            }
          />
        </FormField>

        <FormField id="echelle-max" label={t('champs.echelleMax')} required>
          <Input
            type="number"
            value={String(echelle.maximum)}
            readOnly={lectureSeule}
            onChange={(evenement) =>
              changer({ ...echelle, maximum: Number(evenement.target.value) })
            }
          />
        </FormField>

        <FormField id="echelle-pas" label={t('champs.pas')} required>
          <Select
            value={echelle.pas}
            disabled={lectureSeule}
            onChange={(evenement) =>
              changer({ ...echelle, pas: evenement.target.value as PasEchelle })
            }
          >
            <option value="ENTIER">{t('pas.entier')}</option>
            <option value="DEMI_POINT">{t('pas.demi_point')}</option>
          </Select>
        </FormField>
      </div>

      {/* `CA-4` — chaque palier se nomme : « 3 » ne dit rien, « Conforme aux
          attentes » dit tout. */}
      <div className="grid gap-3 md:grid-cols-2">
        {valeursDeLEchelle(echelle).map((demiPoints) => (
          <FormField
            key={demiPoints}
            id={`palier-${String(demiPoints)}`}
            label={t('champs.palier', { valeur: demiPoints / 2 })}
          >
            <Input
              value={echelle.libelles?.[String(demiPoints)] ?? ''}
              readOnly={lectureSeule}
              onChange={(evenement) =>
                changer({
                  ...echelle,
                  libelles: { ...echelle.libelles, [String(demiPoints)]: evenement.target.value },
                })
              }
            />
          </FormField>
        ))}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Les critères — CA-5
// ---------------------------------------------------------------------------

/** Critères courants d'une évaluation ; « Ajouter » en accepte un autre. */
const CRITERES_PROPOSES: readonly string[] = [
  'Qualité du travail',
  'Productivité',
  'Atteinte des objectifs',
  'Compétences techniques',
  'Autonomie',
  'Travail en équipe',
  'Communication',
  'Initiative',
  'Résolution de problèmes',
  'Organisation',
  'Relation client',
  'Assiduité et ponctualité',
  'Leadership',
  'Adaptabilité',
];

function Criteres({
  criteres,
  lectureSeule,
  changer,
  deplacer,
}: {
  criteres: readonly CritereInput[];
  lectureSeule: boolean;
  changer: (criteres: CritereInput[]) => void;
  deplacer: (index: number, pas: number) => void;
}): React.JSX.Element {
  const t = useTranslations('evaluations');

  const modifier = (index: number, champ: Partial<CritereInput>): void => {
    changer(criteres.map((critere, rang) => (rang === index ? { ...critere, ...champ } : critere)));
  };

  return (
    <section aria-labelledby="criteres-titre" className="space-y-3">
      <h3 id="criteres-titre" className="text-sm font-semibold">
        {t('criteres')}
      </h3>

      <ul className="space-y-3">
        {criteres.map((critere, index) => (
          <li
            key={index}
            className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
          >
            <div className="grid gap-3 md:grid-cols-2">
              <FormField
                id={`critere-${String(index)}-libelle`}
                label={t('champs.libelle')}
                required
              >
                <SelecteurAjout
                  value={critere.libelle}
                  disabled={lectureSeule}
                  options={CRITERES_PROPOSES.filter(
                    (nom) =>
                      nom === critere.libelle || !criteres.some((autre) => autre.libelle === nom),
                  ).map((nom) => ({ value: nom, label: nom }))}
                  dejaPris={criteres.filter((_, rang) => rang !== index).map((c) => c.libelle)}
                  onChange={(libelle) => modifier(index, { libelle })}
                  onAjouter={(libelle) => modifier(index, { libelle })}
                />
              </FormField>

              <FormField
                id={`critere-${String(index)}-ponderation`}
                label={t('champs.ponderation')}
                required
              >
                <Input
                  type="number"
                  step="0.01"
                  value={String(critere.ponderation / 100)}
                  readOnly={lectureSeule}
                  onChange={(evenement) =>
                    modifier(index, {
                      // Saisie en pour cent, stockage en **centièmes** : la
                      // conversion vit ici, au bord, et nulle part ailleurs.
                      ponderation: Math.round(Number(evenement.target.value) * 100),
                    })
                  }
                />
              </FormField>
            </div>

            <FormField
              id={`critere-${String(index)}-consigne`}
              label={t('champs.consigne')}
              hint={t('aideConsigne')}
            >
              <Input
                value={critere.consigne ?? ''}
                readOnly={lectureSeule}
                onChange={(evenement) => modifier(index, { consigne: evenement.target.value })}
              />
            </FormField>

            {/* `HRP-084` — le garde-fou de `RG-EVA-04` : tous les critères ne
                s'écartent pas. La décision est prise **ici**, une fois, sur
                la grille, et non au cas par cas par chaque manager — sinon
                deux évaluations ne se compareraient plus. */}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={critere.exclusionAutorisee ?? false}
                disabled={lectureSeule}
                onChange={(evenement) =>
                  modifier(index, { exclusionAutorisee: evenement.target.checked })
                }
              />
              {t('champs.exclusionAutorisee')}
            </label>

            {lectureSeule ? null : (
              <div className="flex flex-wrap gap-2">
                {/* `CA-5` — le réordonnancement au clavier : deux boutons,
                    atteignables sans souris. */}
                <Button variant="outline" size="sm" onClick={() => deplacer(index, -1)}>
                  {t('monter', { libelle: critere.libelle })}
                </Button>
                <Button variant="outline" size="sm" onClick={() => deplacer(index, 1)}>
                  {t('descendre', { libelle: critere.libelle })}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    changer(
                      criteres
                        .filter((_critere, rang) => rang !== index)
                        .map((restant, rang) => ({ ...restant, ordre: rang })),
                    )
                  }
                >
                  {t('retirerCritere', { libelle: critere.libelle })}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {lectureSeule ? null : (
        <Button
          variant="outline"
          onClick={() =>
            changer([
              ...criteres,
              {
                libelle: '',
                consigne: null,
                ponderation: 0,
                ordre: criteres.length,
                obligatoire: true,
                exclusionAutorisee: false,
              },
            ])
          }
        >
          {t('ajouterCritere')}
        </Button>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

/**
 * Traduit un refus par son **code**, jamais par le message technique.
 *
 * Le refus de pondération porte le total obtenu (`HRP-076`) : la phrase le
 * reprend, parce que « le total ne fait pas 100 % » ferait recompter à la
 * main une grille de douze critères.
 */
function traduire(
  cause: unknown,
  t: (cle: string, params?: Record<string, string | number>) => string,
  tErreurs: (cle: string) => string,
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const detail = cause.details?.[0];
  if (!detail?.rule) return tErreurs(cause.code);

  const params = detail.params as
    { total?: number; campagnes?: string; nombre?: number } | undefined;
  const total = Number(params?.total ?? 0) / 100;

  // Les paramètres des différents refus voyagent ensemble : `next-intl`
  // ignore ceux que la phrase ne cite pas, et un aiguillage par règle aurait
  // fait oublier le quatrième le jour où il s'ajoute (`HRP-080`).
  return t(`erreurs.${detail.rule}`, {
    total: formatNumber(total),
    campagnes: params?.campagnes ?? '',
    nombre: Number(params?.nombre ?? 0),
  });
}
