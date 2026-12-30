import { Injectable } from '@nestjs/common';
import {
  BORNES_PERIODE,
  DUREE_CONSERVATION_EXECUTION_MS,
  INDICATEURS,
  PERMISSIONS,
  REFUS_GENERATEUR,
  catalogueGenerateur,
  confirmationRequise,
  decouperPeriode,
  definitionRapportSchema,
  estimerCout,
  type AxeRapport,
  type CelluleRapport,
  type CodeIndicateur,
  type DefinitionRapport,
  type DimensionRapport,
  type DomaineCatalogue,
  type EffectiveRights,
  type EstimationCout,
  type EstimationRapport,
  type ExecutionRapportVue,
  type Periode,
  type PorteRapport,
  type RapportCalcule,
  type ReponseCalculRapport,
  type ResultatIndicateur,
  type StatutExecutionRapport,
  type ValeurComposee,
  type ValeurDimension,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../../authz/authz-context';
import { ApiException } from '../../common/errors/api-exception';
import { requireTenantId } from '../../common/tenant/tenant-context';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { presentPendant, type FiltreDossiers } from '../calculateurs';
import { IndicateursService, aujourdhui } from '../indicateurs.service';

/**
 * Le calcul d'un rapport composé (`HRP-132`, `EXI-REP-04`, `RG-REP-01`).
 *
 * **Ce service ne calcule aucun indicateur.** Il découpe — une période en
 * mois, une population en départements — et pose à chaque morceau la
 * question que le tableau de bord pose déjà, par `IndicateursService` : même
 * montage de contexte (`contexteComposable`), même calcul (`calculerDans`),
 * même seuil (`construireResultat`). C'est toute la réponse à `CA-2` et à
 * `CA-4` : une cellule **est** un tableau de bord resserré, et il n'existe
 * aucune requête parallèle qui pourrait rendre un autre turnover.
 *
 * **Le périmètre vient de la porte** (`CA-3`) : la route déclare
 * `rapports.rh.consulter` ou `rapports.equipe.consulter`, l'extension
 * `authz-scope` en pose la portée sur chaque dossier lu — axes compris —, et
 * la tâche de fond repose la même portée au nom du demandeur
 * (`runWithAuthzScope`, `HRP-129`). Rien dans la définition ne décrit une
 * population.
 *
 * **Les axes sont lus sous la portée**, sur la population de la période :
 * un manager voit les départements où il a quelqu'un, pas l'organigramme
 * entier. Une colonne de deux personnes apparaît avec son nom et des valeurs
 * masquées — exactement comme une ligne de `repartition_departement`
 * (`HRP-095`) : le nom d'un département n'est pas une donnée personnelle,
 * son turnover sur deux personnes en est une.
 */
@Injectable()
export class GenerateurRapportsService {
  private prevenir: () => void = () => undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly indicateurs: IndicateursService,
  ) {}

  /** La tâche de fond s'abonne ici : elle dépend de ce service, jamais l'inverse. */
  surMiseEnFile(prevenir: () => void): void {
    this.prevenir = prevenir;
  }

  catalogue(droits: EffectiveRights): readonly DomaineCatalogue[] {
    return catalogueGenerateur((permission) => droits.has(permission));
  }

  /** `CA-6` — ce que coûterait la combinaison, sans rien calculer. */
  async estimer(
    definition: DefinitionRapport,
    droits: EffectiveRights,
  ): Promise<EstimationRapport> {
    const prepare = await this.preparer(definition, droits);
    return {
      axes: prepare.axes.map((axe) => ({ dimension: axe.dimension, valeurs: axe.valeurs.length })),
      cout: prepare.cout,
      indicateursFermes: prepare.fermes,
    };
  }

  /**
   * Calcule, ou diffère (`CA-6`).
   *
   * **L'avertissement est exigé au serveur** (`HRP-087`, `HRP-098`,
   * `HRP-113`) : un coût confirmé à l'écran disparaît au premier appel direct
   * à l'API. Et il n'est demandé **que s'il y a un coût** — une case cochée
   * à chaque fois est une case qu'on ne lit plus (`HRP-079`).
   */
  async calculer(
    definition: DefinitionRapport,
    porte: PorteRapport,
    droits: EffectiveRights,
    options: { confirmation: boolean; rapportId: string | null; demandeurId: string },
  ): Promise<ReponseCalculRapport> {
    const prepare = await this.preparer(definition, droits);
    exigerConfirmation(prepare.cout, options.confirmation);

    if (prepare.cout.niveau === 'TACHE_DE_FOND') {
      const execution = await this.differer(definition, porte, prepare.cout, options);
      return { statut: 'DIFFERE', execution };
    }
    return { statut: 'CALCULE', rapport: await this.executerPrepare(prepare, porte) };
  }

  /**
   * Le calcul d'un export immédiat (`CA-5`, `CA-6`).
   *
   * Même avertissement que l'écran ; au-delà du seuil de tâche de fond,
   * l'export **ne calcule pas** et renvoie à l'exécution différée, dont le
   * résultat s'exporte à son tour — un téléchargement qui tiendrait une
   * requête ouverte des minutes durant serait coupé par le premier proxy
   * venu, et l'export tronqué laisserait une trace sans fichier.
   */
  async pourExport(
    definition: DefinitionRapport,
    droits: EffectiveRights,
    confirmation: boolean,
  ): Promise<RapportCalcule> {
    const prepare = await this.preparer(definition, droits);
    if (prepare.cout.niveau === 'TACHE_DE_FOND') {
      throw ApiException.conflict('Composed report too costly for a direct export', [
        {
          field: 'definition',
          rule: REFUS_GENERATEUR.EXPORT_DIFFERE,
          params: { calculs: prepare.cout.calculs },
        },
      ]);
    }
    exigerConfirmation(prepare.cout, confirmation);
    return this.executerPrepare(prepare, 'RH');
  }

  /**
   * Le résultat d'une exécution terminée, pour l'export — RH seulement.
   *
   * **Calculé sous la portée de `consulter`, exporté sous celle
   * d'`exporter`** : les deux coïncident pour tous les rôles système, mais un
   * rôle personnalisé (`HRP-098`) peut les découpler, et sortir en fichier
   * un chiffre d'entreprise sous un droit d'export porté sur un site serait
   * exactement l'élargissement que `CA-5` interdit. Différentes, l'export
   * refuse plutôt que de deviner laquelle prévaut.
   */
  async resultatExportable(
    id: string,
    demandeurId: string,
    droits: EffectiveRights,
  ): Promise<{ rapport: RapportCalcule; rapportId: string | null }> {
    const lecture = droits.get(PERMISSIONS.RAPPORTS_RH_CONSULTER);
    const export_ = droits.get(PERMISSIONS.RAPPORTS_RH_EXPORTER);
    if (JSON.stringify(lecture) !== JSON.stringify(export_)) {
      throw ApiException.conflict('Export scope differs from the scope of the run', [
        { field: 'portee', rule: REFUS_GENERATEUR.EXPORT_PORTEE_DIFFERENTE },
      ]);
    }
    const execution = await this.execution(id, demandeurId, 'RH');
    if (execution.statut !== 'TERMINEE' || execution.rapport === null) {
      throw ApiException.conflict('Composed report run is not finished', [
        { field: 'statut', rule: REFUS_GENERATEUR.EXECUTION_NON_TERMINEE },
      ]);
    }
    return { rapport: execution.rapport, rapportId: execution.rapportId };
  }

  /**
   * Le calcul complet, sans seuil de bascule — celui de la tâche de fond et
   * de l'export. Le plafond, lui, tient toujours.
   */
  async composer(
    definition: DefinitionRapport,
    porte: PorteRapport,
    droits: EffectiveRights,
  ): Promise<RapportCalcule> {
    const prepare = await this.preparer(definition, droits);
    return this.executerPrepare(prepare, porte);
  }

  // -------------------------------------------------------------------------
  // Les exécutions différées
  // -------------------------------------------------------------------------

  /** Les exécutions encore lisibles de l'appelant, par cette porte. */
  async executions(
    demandeurId: string,
    porte: PorteRapport,
  ): Promise<readonly ExecutionRapportVue[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.composedReportRun.findMany({
          where: { requestedByUserId: demandeurId, gate: porte },
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: SELECTION_EXECUTION_SANS_RESULTAT,
        }),
    );
    return lignes.map((ligne) => vueExecution({ ...ligne, result: null }));
  }

  /**
   * Une exécution, **relation dans le `where`** (`HRP-081`) : celle d'un autre
   * compte, ou d'une autre porte, n'est pas lue — 404, jamais 403.
   *
   * La porte compte autant que le demandeur : un résultat calculé sur
   * l'entreprise ne se relit pas par la porte de l'équipe, même par la
   * personne qui l'a demandé — sinon la porte d'équipe aurait rendu ce que
   * sa portée ne contient pas.
   */
  async execution(
    id: string,
    demandeurId: string,
    porte: PorteRapport,
  ): Promise<ExecutionRapportVue> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.composedReportRun.findFirst({
          where: { id, requestedByUserId: demandeurId, gate: porte },
          select: { ...SELECTION_EXECUTION_SANS_RESULTAT, result: true },
        }),
    );
    if (!ligne) throw ApiException.notFound('Exécution de rapport');
    return vueExecution(ligne);
  }

  private async differer(
    definition: DefinitionRapport,
    porte: PorteRapport,
    cout: EstimationCout,
    options: { rapportId: string | null; demandeurId: string },
  ): Promise<ExecutionRapportVue> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.composedReportRun.create({
          data: {
            tenantId: requireTenantId(),
            reportId: options.rapportId,
            requestedByUserId: options.demandeurId,
            gate: porte,
            definition: json(definition),
            estimate: json(cout),
          },
          select: SELECTION_EXECUTION_SANS_RESULTAT,
        }),
    );
    this.prevenir();
    return vueExecution({ ...ligne, result: null });
  }

  /** Le résultat d'une exécution, tel que la tâche l'écrit. */
  static terminer(rapport: RapportCalcule, maintenant: Date): Prisma.ComposedReportRunUpdateInput {
    return {
      status: 'TERMINEE',
      result: json(rapport),
      finishedAt: maintenant,
      expiresAt: new Date(maintenant.getTime() + DUREE_CONSERVATION_EXECUTION_MS),
      lastError: null,
    };
  }

  // -------------------------------------------------------------------------
  // La préparation : droits, filtres, axes, coût
  // -------------------------------------------------------------------------

  private async preparer(definition: DefinitionRapport, droits: EffectiveRights): Promise<Prepare> {
    /*
     * La permission supplémentaire d'un indicateur s'applique comme au
     * tableau de bord (`HRP-095`). Un rapport **partagé** peut en contenir un
     * que son lecteur ne lit pas : il est **écarté et dit**, plutôt que de
     * refuser tout le rapport (`HRP-069`, une carte fermée n'emporte pas
     * l'écran) — sauf s'il ne reste rien.
     */
    const lisibles = definition.indicateurs.filter((code) => {
      const permission = INDICATEURS[code].permission;
      return permission === null || droits.has(permission);
    });
    const fermes = definition.indicateurs.filter((code) => !lisibles.includes(code));
    if (lisibles.length === 0) {
      throw ApiException.forbidden('No readable indicator in this composed report', [
        { field: 'indicateurs', rule: REFUS_GENERATEUR.AUCUN_INDICATEUR_LISIBLE },
      ]);
    }

    const base = await this.filtreDeBase(definition);
    const axes = await Promise.all(
      definition.dimensions.map((dimension) => this.axe(dimension, definition, base)),
    );
    const cout = estimerCout(
      lisibles.length,
      axes.map((axe) => axe.valeurs.length),
    );
    if (cout.niveau === 'REFUSE') {
      // 422 : c'est la composition qui est en cause, pas la situation
      // (`HRP-076`) — on la reformule, on n'attend pas.
      throw ApiException.validation([
        {
          field: 'definition',
          rule: REFUS_GENERATEUR.TROP_COUTEUX,
          params: { calculs: cout.calculs, cellules: cout.cellules },
        },
      ]);
    }
    return { definition, lisibles, fermes, base, axes, cout };
  }

  /**
   * Les filtres en noms de colonnes, **après vérification d'existence** : un
   * identifiant inconnu répond 404, comme le tableau de bord (`HRP-096`) —
   * l'ignorer aurait rendu un rapport d'entreprise sous un titre de
   * département.
   */
  private async filtreDeBase(definition: DefinitionRapport): Promise<FiltreDossiers> {
    const { departementId, siteId, gradeId } = definition.filtres;
    const [departement, site, grade] = await Promise.all([
      departementId === undefined
        ? true
        : this.prisma.db.department.findUnique({
            where: { id: departementId },
            select: { id: true },
          }),
      siteId === undefined
        ? true
        : this.prisma.db.site.findUnique({ where: { id: siteId }, select: { id: true } }),
      gradeId === undefined || gradeId === null
        ? true
        : this.prisma.db.grade.findUnique({ where: { id: gradeId }, select: { id: true } }),
    ]);
    if (!departement) throw ApiException.notFound('Département');
    if (!site) throw ApiException.notFound('Site');
    if (!grade) throw ApiException.notFound('Grade');

    const filtre: FiltreDossiers = {};
    if (departementId !== undefined) filtre.departmentId = departementId;
    if (siteId !== undefined) filtre.siteId = siteId;
    if (gradeId !== undefined) filtre.gradeId = gradeId;
    return filtre;
  }

  /**
   * Les valeurs d'un axe.
   *
   * Pour un attribut de dossier : celles **présentes dans la population** de
   * la période, sous la portée — `groupBy` sur `employee`, qui est dans
   * `SCOPED_MODELS` (`HRP-036`). Un département vide n'ouvre pas de colonne :
   * il n'y aurait rien à y lire, et l'afficher aurait révélé à un manager
   * l'existence d'une structure qu'aucune de ses lectures ne lui montre.
   */
  private async axe(
    dimension: DimensionRapport,
    definition: DefinitionRapport,
    base: FiltreDossiers,
  ): Promise<AxeRapport> {
    if (dimension === 'PERIODE') {
      // `verifierDefinition` a déjà exigé la granularité.
      const granularite = definition.granularite ?? 'MOIS';
      return {
        dimension,
        valeurs: decouperPeriode(definition.periode, granularite).map((p) => ({
          dimension,
          cle: `${p.debut}/${p.fin}`,
          libelle: p.cle,
        })),
      };
    }

    const where = { ...presentPendant(definition.periode), ...base };
    if (dimension === 'DEPARTEMENT') {
      const groupes = await this.prisma.db.employee.groupBy({ by: ['departmentId'], where });
      const noms = await this.prisma.db.department.findMany({
        where: { id: { in: groupes.map((g) => g.departmentId) } },
        select: { id: true, name: true },
      });
      return { dimension, valeurs: trier(dimension, noms) };
    }
    if (dimension === 'SITE') {
      const groupes = await this.prisma.db.employee.groupBy({ by: ['siteId'], where });
      const noms = await this.prisma.db.site.findMany({
        where: { id: { in: groupes.map((g) => g.siteId) } },
        select: { id: true, name: true },
      });
      return { dimension, valeurs: trier(dimension, noms) };
    }

    const groupes = await this.prisma.db.employee.groupBy({ by: ['gradeId'], where });
    const ids = groupes.flatMap((g) => (g.gradeId === null ? [] : [g.gradeId]));
    const noms = await this.prisma.db.grade.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    const valeurs = trier(dimension, noms);
    // « Sans grade » en dernier : c'est une case à part, pas un grade de plus.
    return groupes.some((g) => g.gradeId === null)
      ? { dimension, valeurs: [...valeurs, { dimension, cle: null, libelle: SANS_GRADE }] }
      : { dimension, valeurs };
  }

  // -------------------------------------------------------------------------
  // L'exécution
  // -------------------------------------------------------------------------

  private async executerPrepare(prepare: Prepare, porte: PorteRapport): Promise<RapportCalcule> {
    const { definition, lisibles, base, axes } = prepare;
    // **Un seul jour pour toute la réponse** (`CA-4` de `HRP-096`).
    const instant = aujourdhui();

    const totaux = await this.cellule(definition.periode, base, instant, lisibles);
    const combinaisons = produitCartesien(axes.map((axe) => axe.valeurs));

    const cellules: CelluleRapport[] = [];
    // Par lots : chaque cellule lance déjà ses indicateurs en parallèle, et
    // trois cents cellules lancées d'un coup épuiseraient le pool de
    // connexions pour tout le monde.
    for (let i = 0; i < combinaisons.length; i += CELLULES_EN_PARALLELE) {
      const lot = combinaisons.slice(i, i + CELLULES_EN_PARALLELE);
      cellules.push(
        ...(await Promise.all(
          lot.map(async (coordonnees) => {
            const { periode, filtre } = appliquer(coordonnees, definition.periode, base);
            const calcul = await this.cellule(periode, filtre, instant, lisibles);
            return { coordonnees, population: calcul.population, valeurs: calcul.valeurs };
          }),
        )),
      );
    }

    return {
      definition,
      porte,
      periode: { ...definition.periode, bornes: BORNES_PERIODE },
      instant,
      population: totaux.population,
      indicateurs: lisibles.map((code) => INDICATEURS[code]),
      indicateursFermes: prepare.fermes,
      axes,
      totaux: totaux.valeurs,
      cellules,
      cout: prepare.cout,
    };
  }

  private async cellule(
    periode: Periode,
    filtre: FiltreDossiers,
    instant: string,
    codes: readonly CodeIndicateur[],
  ): Promise<{ population: number; valeurs: readonly ValeurComposee[] }> {
    const contexte = await this.indicateurs.contexteComposable(periode, filtre, instant);
    const resultats = await Promise.all(
      codes.map((code) => this.indicateurs.calculerDans(contexte, code)),
    );
    return { population: contexte.population, valeurs: resultats.map(valeurDe) };
  }
}

// ---------------------------------------------------------------------------

const CELLULES_EN_PARALLELE = 4;
const SANS_GRADE = 'Sans grade';

interface Prepare {
  definition: DefinitionRapport;
  lisibles: readonly CodeIndicateur[];
  fermes: readonly CodeIndicateur[];
  base: FiltreDossiers;
  axes: readonly AxeRapport[];
  cout: EstimationCout;
}

/** Le coût annoncé doit avoir été confirmé (`CA-6`) — 409, la saisie est bien formée. */
export function exigerConfirmation(cout: EstimationCout, confirmation: boolean): void {
  if (confirmationRequise(cout.niveau) && !confirmation) {
    throw ApiException.conflict('Cost confirmation required', [
      {
        field: 'confirmation',
        rule: REFUS_GENERATEUR.CONFIRMATION_REQUISE,
        params: { calculs: cout.calculs, cellules: cout.cellules, niveau: cout.niveau },
      },
    ]);
  }
}

function trier(
  dimension: DimensionRapport,
  lignes: readonly { id: string; name: string }[],
): ValeurDimension[] {
  return lignes
    .map((ligne) => ({ dimension, cle: ligne.id, libelle: ligne.name }))
    .sort((a, b) => a.libelle.localeCompare(b.libelle, 'fr'));
}

/** Toutes les combinaisons, dans l'ordre des axes. Sans axe : aucune cellule. */
function produitCartesien(
  axes: readonly (readonly ValeurDimension[])[],
): readonly (readonly ValeurDimension[])[] {
  if (axes.length === 0) return [];
  return axes.reduce<readonly (readonly ValeurDimension[])[]>(
    (combinaisons, valeurs) =>
      combinaisons.flatMap((combinaison) => valeurs.map((valeur) => [...combinaison, valeur])),
    [[]],
  );
}

/**
 * Les coordonnées d'une cellule traduites en période et en resserrement.
 *
 * Le resserrement **s'ajoute** au filtre de base, il ne le remplace pas —
 * `verifierDefinition` refuse d'ailleurs de filtrer et de découper sur le
 * même axe.
 */
function appliquer(
  coordonnees: readonly ValeurDimension[],
  periodeEntiere: Periode,
  base: FiltreDossiers,
): { periode: Periode; filtre: FiltreDossiers } {
  let periode = periodeEntiere;
  const filtre: FiltreDossiers = { ...base };
  for (const valeur of coordonnees) {
    switch (valeur.dimension) {
      case 'PERIODE': {
        const [debut, fin] = (valeur.cle ?? '').split('/');
        if (debut && fin) periode = { debut, fin };
        break;
      }
      case 'DEPARTEMENT':
        if (valeur.cle !== null) filtre.departmentId = valeur.cle;
        break;
      case 'SITE':
        if (valeur.cle !== null) filtre.siteId = valeur.cle;
        break;
      case 'GRADE':
        filtre.gradeId = valeur.cle;
        break;
    }
  }
  return { periode, filtre };
}

/** Le résultat du moteur, sans la déclaration qui voyage une fois (`CA-9`). */
function valeurDe(resultat: ResultatIndicateur): ValeurComposee {
  return {
    code: resultat.code,
    reference: resultat.reference,
    population: resultat.population,
    valeur: resultat.valeur,
    masque: resultat.masque,
    motifMasquage: resultat.motifMasquage,
    series: resultat.series,
  };
}

/** Un objet du contrat, tel que Prisma l'attend dans une colonne `jsonb`. */
function json(valeur: object): Prisma.InputJsonValue {
  return valeur as unknown as Prisma.InputJsonValue;
}

const SELECTION_EXECUTION_SANS_RESULTAT = {
  id: true,
  reportId: true,
  gate: true,
  status: true,
  estimate: true,
  createdAt: true,
  finishedAt: true,
  expiresAt: true,
  report: { select: { name: true } },
} as const;

interface LigneExecution {
  id: string;
  reportId: string | null;
  gate: string;
  status: StatutExecutionRapport;
  estimate: unknown;
  createdAt: Date;
  finishedAt: Date | null;
  expiresAt: Date | null;
  report: { name: string } | null;
  result: unknown;
}

function vueExecution(ligne: LigneExecution): ExecutionRapportVue {
  return {
    id: ligne.id,
    rapportId: ligne.reportId,
    nom: ligne.report?.name ?? null,
    porte: ligne.gate as PorteRapport,
    statut: ligne.status,
    demandeeLe: ligne.createdAt.toISOString(),
    termineeLe: ligne.finishedAt?.toISOString() ?? null,
    expireLe: ligne.expiresAt?.toISOString() ?? null,
    cout: ligne.estimate as EstimationCout,
    rapport: ligne.status === 'TERMINEE' ? (ligne.result as RapportCalcule) : null,
  };
}

/**
 * Relit une définition enregistrée par le schéma partagé : une définition
 * qui ne passe plus — un indicateur retiré du registre, une règle resserrée —
 * n'est pas calculée « au mieux », elle est dite (`HRP-075`, même refus de
 * relire une forme périmée).
 */
export function relireDefinition(brute: unknown): DefinitionRapport {
  const lue = definitionRapportSchema.safeParse(brute);
  if (!lue.success) {
    const premier = lue.error.issues[0] as { params?: { rule?: unknown } } | undefined;
    const regle = premier?.params?.rule;
    throw ApiException.conflict('Stored definition no longer valid', [
      {
        field: 'definition',
        rule: typeof regle === 'string' ? regle : REFUS_GENERATEUR.DEFINITION_PERIMEE,
      },
    ]);
  }
  return lue.data;
}
