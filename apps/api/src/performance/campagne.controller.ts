import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  PERMISSIONS,
  creerCampagneSchema,
  criteresEligibiliteSchema,
  idModeleSchema,
  lancerCampagneSchema,
  modifierCampagneSchema,
  relancerCampagneSchema,
} from '@hrp/shared';
import type {
  ApercuCampagne,
  CampagneFiche,
  EvaluationSansEvaluateur,
  CreerCampagneInput,
  CriteresEligibilite,
  LancerCampagneInput,
  ModifierCampagneInput,
  RapportLancement,
  RelanceEnvoyee,
  RelancerCampagneInput,
  SuiviCampagne,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { CampagneService } from './campagne.service';
import { ReaffectationEvaluationsService } from './reaffectation.service';
import { SuiviCampagneService } from './suivi.service';

/**
 * Campagnes d'évaluation (HRP-078, `EXI-PER-02`).
 *
 * **L'aperçu est un endpoint à part** (`POST …/apercu`) et non un drapeau
 * `simulation` sur le lancement : `CA-5` ne doit pas dépendre d'un booléen
 * qu'on inverse un jour — même arbitrage que l'analyse d'import (`HRP-047`)
 * et que la simulation de règle d'acquisition (`HRP-057`). Il **n'écrit
 * rien**, et c'est ce qui permet de le laisser ouvert à la lecture.
 *
 * `lancer` et `cloturer` sont des `POST` sur une sous-ressource, pas des
 * `PATCH` de statut : ce sont des gestes avec leurs propres règles et leur
 * propre entrée d'audit (`HRP-036`, même raisonnement).
 */
@Controller('performance/campagnes')
export class CampagneController {
  constructor(
    private readonly campagnes: CampagneService,
    private readonly reaffectations: ReaffectationEvaluationsService,
    private readonly suivis: SuiviCampagneService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER)
  async lister(): Promise<CampagneFiche[]> {
    return this.campagnes.lister();
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER)
  async lire(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<CampagneFiche> {
    return this.campagnes.lire(id);
  }

  @Post()
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER)
  async creer(
    @Body(zodPipe(creerCampagneSchema)) body: CreerCampagneInput,
  ): Promise<CampagneFiche> {
    return this.campagnes.creer(body);
  }

  /** `CA-8` — en brouillon, tout ; lancée, seules les échéances. */
  @Patch(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(modifierCampagneSchema)) body: ModifierCampagneInput,
  ): Promise<CampagneFiche> {
    return this.campagnes.modifier(id, body);
  }

  /**
   * `CA-4`, `CA-5` — ce que le lancement ferait, sans rien écrire.
   *
   * Déclaré en **lecture** : il ne modifie rien, et c'est l'écran de
   * préparation qui l'appelle à chaque changement de filtre. Exiger le droit
   * de configurer aurait fermé la vérification à qui doit la relire.
   */
  @Post(':id/apercu')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER)
  async apercu(
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(criteresEligibiliteSchema.partial().optional()))
    body: Partial<CriteresEligibilite> | undefined,
  ): Promise<ApercuCampagne> {
    const criteres =
      body && Object.keys(body).length > 0 ? criteresEligibiliteSchema.parse(body) : undefined;
    return this.campagnes.apercu(id, criteres);
  }

  /** `CA-1`, `CA-2`, `CA-3` — l'instantané de `RG-EVA-01`. */
  @Post(':id/lancer')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER)
  async lancer(
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(lancerCampagneSchema)) body: LancerCampagneInput,
  ): Promise<RapportLancement> {
    return this.campagnes.lancer(id, body.ecarterSansManager);
  }

  /**
   * `CA-7` — un brouillon s'efface, une campagne lancée se clôture.
   *
   * **204 sans corps** : il n'y a plus rien à rendre, et renvoyer la fiche
   * supprimée laisserait croire qu'elle existe encore (`HRP-024`, même
   * arbitrage sur la réinitialisation forcée).
   */
  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER)
  async supprimer(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<void> {
    await this.campagnes.supprimer(id);
  }

  /**
   * Les évaluations que plus personne ne porte (`HRP-088`, `CA-5`).
   *
   * **Un endpoint de campagne et non une anomalie de l'aperçu** : l'aperçu
   * de `HRP-079` décrit ce qu'un **lancement** produirait, et son anomalie
   * `SANS_MANAGER` bloque précisément pour qu'une évaluation ne naisse
   * jamais sans porteur. Celle-ci naît plus tard, d'un manager retiré en
   * cours de route, et elle se constate au lieu de s'empêcher.
   *
   * **Dérivé, jamais stocké** (`HRP-038`, `HRP-087`) : un rapport enregistré
   * se périmerait au premier rattachement corrigé, c'est-à-dire au moment
   * même où on le lit.
   *
   * Déclaré en **lecture** (`performance.campagne.consulter`) : constater
   * n'est pas configurer, et c'est le responsable RH qui vient reconfier
   * l'évaluation — ce qu'il fera sur le **dossier** (`RG-EVA-01`,
   * `HRP-079` : l'évaluateur est le manager direct, il ne se choisit pas par
   * campagne).
   */
  @Get(':id/sans-evaluateur')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER)
  async sansEvaluateur(
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<readonly EvaluationSansEvaluateur[]> {
    // La campagne est exigée d'abord : un identifiant inconnu doit répondre
    // **404** et non une liste vide, qui laisserait croire qu'elle existe et
    // qu'elle va bien (`HRP-045`, même règle).
    await this.campagnes.lire(id);
    return this.reaffectations.sansEvaluateur(id);
  }

  /**
   * Le suivi de campagne (`HRP-092`, `PERF-OVR-001`, `CA-1`, `CA-2`,
   * `CA-6`).
   *
   * Déclaré en **lecture** : `performance.campagne.consulter` ouvre l'écran,
   * `…configurer` autorise la relance. Deux permissions et non une, comme la
   * structure (`HRP-034`) et les grilles (`HRP-077`) — c'est ce qui rend la
   * lecture seule possible sans la bricoler à l'affichage, et l'Auditeur,
   * qui détient la première sans la seconde, en est le cas d'usage exact.
   *
   * La **portée se pose toute seule** (`CA-5`) : l'agrégat est ancré sur le
   * dossier évalué, qui est dans `SCOPED_MODELS` (`HRP-036`). Aucun filtre
   * n'est écrit ici (`HRP-017`).
   */
  @Get(':id/suivi')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER)
  async suivi(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<SuiviCampagne> {
    return this.suivis.suivi(id);
  }

  /**
   * La relance manuelle d'un évaluateur (`CA-3`, `CA-4`).
   *
   * **`configurer` et non `consulter`** : relancer est un geste de pilotage,
   * et c'est la population qui lance et clôture une campagne qui l'exerce.
   * Une cinquième permission pour une relance aurait été un droit que
   * personne n'aurait jamais accordé séparément (`HRP-089`, à l'inverse,
   * décrivait bien une autre population).
   *
   * **Un `POST` sur une sous-ressource** : c'est un geste avec sa règle, son
   * entrée d'audit et sa notification, pas un champ qu'on bascule.
   */
  @Post(':id/relancer')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER)
  async relancer(
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(relancerCampagneSchema)) body: RelancerCampagneInput,
  ): Promise<RelanceEnvoyee> {
    return this.suivis.relancer(id, body);
  }

  @Post(':id/cloturer')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER)
  async cloturer(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<CampagneFiche> {
    return this.campagnes.cloturer(id);
  }
}
