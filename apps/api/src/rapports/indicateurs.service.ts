import { Injectable } from '@nestjs/common';
import {
  INDICATEURS,
  construireResultat,
  indicateursLisibles,
  sectionsLisibles,
  BORNES_PERIODE,
  type CadreCalcul,
  type CodeIndicateur,
  type EffectiveRights,
  type Indicateur,
  type PerimetreApplique,
  type Periode,
  type ResultatIndicateur,
  type SectionResultat,
  type SelecteurTableauDeBord,
  type TableauDeBord,
} from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import {
  CALCULATEURS,
  presentPendant,
  type ContexteCalcul,
  type FiltreDossiers,
} from './calculateurs';

/**
 * Le moteur d'indicateurs (`HRP-095`, `HRP-096`, `EXI-REP-02`, `RG-REP-01`).
 *
 * **Un point d'entrée unique**, `calculer(sélecteur, code)`, et c'est tout
 * `CA-6` de `HRP-095` : le tableau de bord (`HRP-096`), le détail
 * (`HRP-097`) et le générateur (`HRP-132`) appellent la même méthode, si
 * bien que deux écrans ne peuvent pas afficher deux chiffres. Un indicateur
 * « recalculé pour l'occasion » n'est pas une duplication qu'on repère en
 * relecture : c'est une seconde définition, et `RG-REP-01` existe parce
 * qu'elle finit par se découvrir en réunion.
 *
 * **Le périmètre n'est jamais une population choisie** (`CA-3`). Elle vient
 * de la portée de la permission que la route déclare, posée par l'extension
 * Prisma `authz-scope` (`HRP-017`) : le moteur ne sait même pas quelle est
 * cette portée, et c'est ce qui le rend incapable de la contourner. Le
 * filtre de `HRP-096` ne fait que **découper dedans**.
 *
 * **Le contexte est monté une fois par réponse** (`CA-4`) : une période, un
 * jour de serveur, un périmètre, une population — et les treize indicateurs
 * s'y adossent. Les calculer chacun avec son propre cadre aurait permis au
 * tableau de bord de changer de jour entre la première carte et la dernière,
 * et au seuil de ré-identification de regarder une population que la moyenne
 * d'à côté n'aurait pas partagée.
 *
 * **Les calculs partent ensemble** : ils ne se lisent pas l'un l'autre, et
 * treize allers-retours en file auraient additionné leurs latences pour rien
 * (`NFR-PER-03`).
 *
 * **La permission supplémentaire est vérifiée ici et non dans la route** :
 * une route déclare exactement un marqueur (`HRP-017`), et le code de
 * l'indicateur arrive en paramètre — c'est donc après la garde que la
 * question se pose. Le refus est un **403** et non un 404 : l'indicateur
 * existe, le catalogue l'a nommé, et le masquer après l'avoir listé serait
 * un mensonge (`HRP-085`, même partage).
 */
@Injectable()
export class IndicateursService {
  constructor(private readonly prisma: PrismaService) {}

  /** Le catalogue, réduit à ce que l'appelant peut demander (`CA-1`). */
  catalogue(droits: EffectiveRights): readonly Indicateur[] {
    return indicateursLisibles((permission) => droits.has(permission));
  }

  /** Le point d'entrée unique (`CA-6` de `HRP-095`). */
  async calculer(
    code: CodeIndicateur,
    selecteur: SelecteurTableauDeBord,
    droits: EffectiveRights,
  ): Promise<ResultatIndicateur> {
    this.exigerLaPermission(INDICATEURS[code], droits);
    const contexte = await this.contexteDe(selecteur);
    return this.calculerDans(contexte, code);
  }

  /** Tous les indicateurs lisibles, à plat. */
  async calculerTous(
    selecteur: SelecteurTableauDeBord,
    droits: EffectiveRights,
  ): Promise<readonly ResultatIndicateur[]> {
    const contexte = await this.contexteDe(selecteur);
    return Promise.all(
      this.catalogue(droits).map((indicateur) => this.calculerDans(contexte, indicateur.code)),
    );
  }

  /**
   * Le tableau de bord `REP-DSH-001` en **un appel** (`HRP-096`, `CA-1`).
   *
   * Un appel par carte aurait fait un écran qui se construit par morceaux et
   * treize fois le même comptage de population (`HRP-069`, même arbitrage) ;
   * surtout, deux cartes auraient pu répondre sur deux périmètres si
   * l'utilisateur changeait de filtre entre-temps, ce que `CA-4` interdit.
   */
  async tableauDeBord(
    selecteur: SelecteurTableauDeBord,
    droits: EffectiveRights,
  ): Promise<TableauDeBord> {
    const contexte = await this.contexteDe(selecteur);
    const perimetre = await this.nommerLePerimetre(selecteur);
    const sections = sectionsLisibles((permission) => droits.has(permission));

    // Tous les calculs de toutes les sections partent ensemble, puis se
    // rangent : les enchaîner section par section aurait mis en file des
    // requêtes qui ne s'attendent pas.
    const codes = sections.flatMap((section) => section.codes);
    const resultats = await Promise.all(codes.map((code) => this.calculerDans(contexte, code)));
    const parCode = new Map(resultats.map((resultat) => [resultat.code, resultat]));

    const sectionsRendues: SectionResultat[] = sections.map((section) => ({
      code: section.code,
      libelle: section.libelle,
      indicateurs: section.codes.flatMap((code) => {
        const resultat = parCode.get(code);
        return resultat ? [resultat] : [];
      }),
    }));

    return {
      periode: { ...contexte.cadre.periode, bornes: BORNES_PERIODE },
      instant: contexte.cadre.instant,
      perimetre,
      population: contexte.population,
      sections: sectionsRendues,
    };
  }

  // -------------------------------------------------------------------------
  // Le contexte d'une réponse
  // -------------------------------------------------------------------------

  /**
   * Un indicateur dans un contexte déjà monté — public pour le générateur
   * (`HRP-132`), qui pose **la même** question cellule par cellule. C'est le
   * seul chemin vers `CALCULATEURS` : `CA-2` de `HRP-132` tient parce qu'il
   * n'en existe pas d'autre.
   */
  async calculerDans(
    contexte: ContexteDeReponse,
    code: CodeIndicateur,
  ): Promise<ResultatIndicateur> {
    return construireResultat(
      INDICATEURS[code],
      contexte.cadre,
      contexte.population,
      await CALCULATEURS[code](contexte),
      // Département, site et période se lisent dans l'annuaire ; le grade non.
      contexte.perimetre.gradeId === undefined,
    );
  }

  /**
   * Le contexte d'une réponse, public pour la composition (`HRP-097`).
   *
   * Partagé et non recalculé : la composition doit regarder **exactement** la
   * population du chiffre, période, jour et périmètre compris — un second
   * montage aurait été le premier endroit où les deux divergent.
   */
  async contextePour(selecteur: SelecteurTableauDeBord): Promise<ContexteDeReponse> {
    return this.contexteDe(selecteur);
  }

  private async contexteDe(selecteur: SelecteurTableauDeBord): Promise<ContexteDeReponse> {
    return this.contexteComposable(
      { debut: selecteur.debut, fin: selecteur.fin },
      filtreDu(selecteur),
      aujourdhui(),
    );
  }

  /**
   * Le contexte d'une cellule du générateur (`HRP-132`) : une période, un
   * resserrement, et **le jour de toute la réponse** — fourni et non relu,
   * pour qu'un rapport de trois cents cellules ne change pas de jour en route
   * (`CA-4` de `HRP-096`, même règle).
   *
   * Le tableau de bord passe par ici aussi : la cellule « Ventes × T1 » et le
   * tableau de bord filtré sur Ventes pour T1 sont **le même montage**.
   */
  async contexteComposable(
    periode: Periode,
    perimetre: FiltreDossiers,
    instant: string,
  ): Promise<ContexteDeReponse> {
    const cadre: CadreCalcul = { periode, instant };

    return {
      prisma: this.prisma,
      periode,
      instant: cadre.instant,
      perimetre,
      cadre,
      population: await this.prisma.db.employee.count({
        where: { ...presentPendant(periode), ...perimetre },
      }),
    };
  }

  /**
   * Le périmètre appliqué, **avec ses noms** (`CA-1`).
   *
   * Un identifiant inconnu de l'entreprise répond **404** : ignorer le filtre
   * aurait rendu un tableau d'entreprise sous un titre de département
   * (`HRP-065`, même refus d'une grille muette). Un département bien réel
   * mais hors de la portée de l'appelant, lui, ne s'annonce pas : il ne reste
   * alors aucun dossier à compter, et le seuil de ré-identification masque
   * tout — ce qui dit « trop peu de monde » et non « ce département existe ».
   */
  private async nommerLePerimetre(selecteur: SelecteurTableauDeBord): Promise<PerimetreApplique> {
    const [departement, site] = await Promise.all([
      selecteur.departementId === undefined
        ? null
        : this.prisma.db.department.findUnique({
            where: { id: selecteur.departementId },
            select: { id: true, name: true },
          }),
      selecteur.siteId === undefined
        ? null
        : this.prisma.db.site.findUnique({
            where: { id: selecteur.siteId },
            select: { id: true, name: true },
          }),
    ]);

    if (selecteur.departementId !== undefined && departement === null) {
      throw ApiException.notFound('Département introuvable.');
    }
    if (selecteur.siteId !== undefined && site === null) {
      throw ApiException.notFound('Site introuvable.');
    }

    return {
      departement: departement && { id: departement.id, nom: departement.name },
      site: site && { id: site.id, nom: site.name },
    };
  }

  /** La permission supplémentaire d'un indicateur, pour la composition. */
  exigerIndicateurLisible(code: CodeIndicateur, droits: EffectiveRights): void {
    this.exigerLaPermission(INDICATEURS[code], droits);
  }

  private exigerLaPermission(declaration: Indicateur, droits: EffectiveRights): void {
    if (declaration.permission && !droits.has(declaration.permission)) {
      throw ApiException.forbidden(
        `L’indicateur ${declaration.code} demande la permission ${declaration.permission}.`,
      );
    }
  }
}

export interface ContexteDeReponse extends ContexteCalcul {
  cadre: CadreCalcul;
}

/** Le sélecteur, réduit à ce qui filtre des dossiers. */
function filtreDu(selecteur: SelecteurTableauDeBord): FiltreDossiers {
  const filtre: FiltreDossiers = {};
  if (selecteur.departementId !== undefined) filtre.departmentId = selecteur.departementId;
  if (selecteur.siteId !== undefined) filtre.siteId = selecteur.siteId;
  return filtre;
}

/**
 * Le jour du **serveur**, en date civile.
 *
 * Jamais l'horloge du poste (`HRP-046`, `HRP-081`, `HRP-091`) : un navigateur
 * mal réglé déciderait sinon de ce qui est « en retard ».
 */
export function aujourdhui(): string {
  return new Date().toISOString().slice(0, 10);
}
