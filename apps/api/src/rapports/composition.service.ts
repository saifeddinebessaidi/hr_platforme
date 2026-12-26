import { Injectable } from '@nestjs/common';
import {
  COMPOSITIONS,
  INDICATEURS,
  INDICATEURS_HORS_SEUIL,
  SEUIL_REIDENTIFICATION,
  colonnesComposition,
  motifMasquage,
  type CodeIndicateur,
  type ColonneComposition,
  type CompositionIndicateur,
  type EffectiveRights,
  type LigneComposition,
  type PaginationQuery,
  type SelecteurTableauDeBord,
} from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import { CONDITIONNEURS, LECTEURS, ancreSurLeDossier, dossiersDuPerimetre } from './compositions';
import { IndicateursService, type ContexteDeReponse } from './indicateurs.service';

/** Ce qu'une composition a besoin de savoir pour être lue : son `where`, ses colonnes. */
export interface ExportPrepare {
  where: Record<string, unknown>;
  colonnes: readonly ColonneComposition[];
}

/**
 * La réconciliation d'un chiffre (`HRP-097`, `REP-DET-001`, `CA-2`).
 *
 * Quatre décisions portent ce service.
 *
 * **Le seuil ferme la composition, et c'est un refus, pas un vide.** Un
 * agrégat masqué dont on pourrait dérouler les lignes n'aurait rien masqué —
 * c'est même l'inverse, les lignes étant nominatives là où l'agrégat ne
 * l'était pas. Le refus est un **409** et non un 422 : la demande est bien
 * formée, c'est la situation qui s'y oppose (`HRP-061`, même partage), et il
 * dit la population et le seuil, parce qu'un refus qui ne dit pas de combien
 * on s'écarte ne se corrige pas.
 *
 * **Une seule composition pour l'écran et pour le fichier.** Même `where`,
 * mêmes colonnes, même seuil : le périmètre (`CA-8`) et la
 * ré-identification (`CA-6`) ne sont écrits qu'une fois, et un export ne
 * peut pas sortir ce que l'écran n'affichait pas.
 *
 * **Le fichier avance par curseur, l'écran par page.** Le décalage n'est
 * cohérent que sur un instantané : une embauche enregistrée pendant l'export
 * décalerait les lots suivants, et une ligne sortirait deux fois ou pas du
 * tout — une erreur silencieuse dans un fichier que plus personne ne
 * recoupera (`HRP-042`). L'écran, lui, affiche une page : il la relit
 * aussitôt si elle a bougé.
 *
 * **Les dossiers du périmètre sont résolus une fois par lecture**, et
 * seulement pour les natures que la base ne porte pas (`compositions.ts`).
 */
@Injectable()
export class CompositionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly indicateurs: IndicateursService,
  ) {}

  /** La composition, page par page, pour l'écran (`CA-1`, `CA-2`). */
  async composer(
    code: CodeIndicateur,
    selecteur: SelecteurTableauDeBord,
    pagination: PaginationQuery,
    droits: EffectiveRights,
  ): Promise<CompositionIndicateur> {
    const { where, colonnes } = await this.preparerExport(code, selecteur, droits);
    const lecteur = LECTEURS[COMPOSITIONS[code].type];

    const [total, items] = await Promise.all([
      lecteur.compter(this.prisma, where),
      lecteur.lire(this.prisma, where, {
        skip: (pagination.page - 1) * pagination.pageSize,
        take: pagination.pageSize,
      }),
    ]);

    return {
      code,
      libelle: INDICATEURS[code].libelle,
      type: COMPOSITIONS[code].type,
      libelleLigne: COMPOSITIONS[code].libelleLigne,
      colonnes,
      items: items.map((ligne) => projeter(ligne, colonnes)),
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  }

  /**
   * La composition **en flux**, lot par lot (`CA-7`).
   *
   * Rend le nombre de lignes écrites : c'est lui que l'audit consigne, et il
   * doit être réel — une trace écrite d'avance mentirait si la connexion se
   * coupait en route (`HRP-042`).
   */
  async diffuser(
    code: CodeIndicateur,
    prepare: ExportPrepare,
    ecrire: (lignes: readonly LigneComposition[]) => Promise<void>,
  ): Promise<number> {
    const { where, colonnes } = prepare;
    const lecteur = LECTEURS[COMPOSITIONS[code].type];

    let curseur: string | undefined;
    let ecrites = 0;

    for (;;) {
      const lot = await lecteur.lire(this.prisma, where, {
        take: TAILLE_DE_LOT,
        ...(curseur ? { cursor: { id: curseur }, skip: 1 } : {}),
      });
      if (lot.length === 0) break;

      await ecrire(lot.map((ligne) => projeter(ligne, colonnes)));

      ecrites += lot.length;
      curseur = lot[lot.length - 1]?.id;
      if (lot.length < TAILLE_DE_LOT) break;
    }

    return ecrites;
  }

  /** Les colonnes du fichier, pour son en-tête et pour l'audit. */
  colonnes(code: CodeIndicateur, droits: EffectiveRights): readonly ColonneComposition[] {
    return colonnesComposition(code, (permission) => droits.has(permission));
  }

  // -------------------------------------------------------------------------

  /**
   * Ce qu'il faut savoir **avant d'écrire le premier octet** d'un export.
   *
   * Public, et c'est tout l'intérêt : la permission de l'indicateur, le
   * périmètre et le seuil (`CA-6`) se vérifient pendant que la réponse peut
   * encore porter un code d'erreur. Préparé à l'intérieur de la diffusion,
   * un refus serait arrivé **après** l'en-tête et la marque d'ordre
   * d'octets — le client aurait reçu un 200 tronqué, c'est-à-dire un fichier
   * qui a l'air vide plutôt qu'un refus qui se lit.
   */
  async preparerExport(
    code: CodeIndicateur,
    selecteur: SelecteurTableauDeBord,
    droits: EffectiveRights,
  ): Promise<ExportPrepare> {
    // La permission de l'indicateur d'abord : refuser plus tard aurait
    // demandé de lire des lignes qu'on n'a pas le droit d'agréger.
    this.indicateurs.exigerIndicateurLisible(code, droits);

    const contexte = await this.indicateurs.contextePour(selecteur);
    this.exigerLeSeuil(code, contexte);

    const dossiers = ancreSurLeDossier(code) ? await this.dossiersDu(contexte) : [];

    return {
      where: CONDITIONNEURS[code](contexte, dossiers),
      colonnes: this.colonnes(code, droits),
    };
  }

  /**
   * `CA-6` — au-dessous du seuil, la composition ne s'ouvre pas.
   *
   * Le refus **nomme la population et le seuil** : « masqué » seul laisserait
   * croire à un droit manquant, et c'est au périmètre qu'il faut toucher.
   */
  private exigerLeSeuil(code: CodeIndicateur, contexte: ContexteDeReponse): void {
    // Les mouvements d'effectif n'ont pas de seuil : la portée suffit.
    if (INDICATEURS_HORS_SEUIL.includes(code)) return;
    if (motifMasquage(contexte.population) === null) return;

    throw ApiException.conflict(
      'Composition below the re-identification threshold',
      // La **règle et ses paramètres** plutôt qu'une phrase (`HRP-007`) : le
      // message part aux journaux, l'écran construit le français depuis le
      // code — et sans le chiffre, « masqué » laisserait croire à un droit
      // manquant quand c'est au périmètre qu'il faut toucher (`HRP-061`).
      [
        {
          field: 'perimetre',
          rule: 'seuil-reidentification',
          params: { population: contexte.population, seuil: SEUIL_REIDENTIFICATION },
        },
      ],
    );
  }

  /**
   * Les dossiers du périmètre, **sous la portée** (`HRP-092`).
   *
   * Lus une fois par composition, pour les seules natures que la base ne
   * porte pas. Les `id` seuls : c'est une clé de jointure, pas une liste de
   * personnes.
   */
  private async dossiersDu(contexte: ContexteDeReponse): Promise<string[]> {
    const dossiers = await this.prisma.db.employee.findMany({
      where: dossiersDuPerimetre(contexte),
      select: { id: true },
    });
    return dossiers.map((dossier) => dossier.id);
  }
}

/**
 * Taille d'un lot de lecture en flux.
 *
 * Assez grand pour que dix mille lignes tiennent en vingt allers-retours,
 * assez petit pour qu'aucun n'occupe la mémoire (`HRP-042`, même valeur).
 */
export const TAILLE_DE_LOT = 500;

/**
 * Réduit une ligne aux colonnes retenues.
 *
 * **Au service et non à l'écran** : une valeur retirée de l'affichage mais
 * laissée dans le corps de la réponse est à un onglet réseau de distance
 * (`HRP-040`), et la même ligne part dans le fichier.
 */
function projeter(
  ligne: LigneComposition,
  colonnes: readonly ColonneComposition[],
): LigneComposition {
  const valeurs: Record<string, string> = {};
  for (const colonne of colonnes) {
    valeurs[colonne.cle] = ligne.valeurs[colonne.cle] ?? '';
  }
  return { id: ligne.id, valeurs };
}
