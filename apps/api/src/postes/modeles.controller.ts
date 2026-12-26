import {
  PERMISSIONS,
  creerModelePosteSchema,
  dupliquerModelePosteSchema,
  listerModelesPosteSchema,
  modifierModelePosteSchema,
  grantedScope,
  type CreerModelePosteInput,
  type DupliquerModelePosteInput,
  type ListerModelesPosteQuery,
  type ModelePosteFiche,
  type ModelePosteLigne,
  type ModifierModelePosteInput,
  type PreRemplissageDemandePoste,
  type ReferentielDemandePoste,
} from '@hrp/shared';
import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { ModelesPosteService } from './modeles.service';
import { PostesService } from './postes.service';

/**
 * Modèles de fiches de poste (`HRP-109`, `EXI-POS-02`, écran `POS-TPL-001`).
 *
 * **Deux permissions, deux populations** (`HRP-034`, `HRP-077`, `HRP-092`,
 * même arbitrage) : `postes.modele.consulter` ouvre l'écran,
 * `postes.modele.configurer` autorise à écrire — et c'est ce qui rend `CA-7`
 * possible sans bricoler la lecture seule à l'affichage.
 *
 * **Il n'existe pas de `DELETE`.** Une fiche citée par une demande ne
 * s'efface pas, elle s'archive (`HRP-033`, `CA-4`) ; et une fiche jamais
 * citée s'archive aussi, parce que deux gestes pour le même résultat auraient
 * laissé choisir celui qui perd la trace.
 *
 * **Le `PATCH` n'existe que pour un brouillon** (`CA-2`) : sur un modèle
 * publié, le même corps s'envoie à `POST /:id/versions`. Le service refuse en
 * 409 **et dit quoi faire à la place** — un refus qui ne nomme pas le geste
 * de remplacement envoie chercher un droit qui n'existe pas.
 *
 * **Aucune entrée de menu propre** (`HRP-092`, `HRP-094`) : le catalogue se
 * range sous les paramètres de l'entreprise, et c'est `HRP-107` qui livrera
 * l'écran qui s'en sert.
 */

const idSchema = z.uuid();

@Controller('postes/modeles')
export class ModelesPosteController {
  constructor(
    private readonly modeles: ModelesPosteService,
    private readonly postes: PostesService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONSULTER)
  async lister(
    @Query(zodPipe(listerModelesPosteSchema)) query: ListerModelesPosteQuery,
    @Req() requete: Request,
  ): Promise<ModelePosteLigne[]> {
    return this.modeles.lister(query, peutConfigurer(requete));
  }

  /** Les intitulés proposés : l'administrateur ne lit pas les demandes de poste. */
  @Get('referentiel')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONSULTER)
  async referentiel(): Promise<ReferentielDemandePoste> {
    return this.postes.referentiel();
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONSULTER)
  async lire(@Param('id') id: string, @Req() requete: Request): Promise<ModelePosteFiche> {
    return this.modeles.lire(this.identifiant(id), peutConfigurer(requete));
  }

  /** `CA-2` — « les versions précédentes restent consultables ». */
  @Get(':id/versions')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONSULTER)
  async versions(@Param('id') id: string, @Req() requete: Request): Promise<ModelePosteLigne[]> {
    return this.modeles.lignee(this.identifiant(id), peutConfigurer(requete));
  }

  /**
   * `CA-1` — le contenu à copier, dans la forme du formulaire de `HRP-107`.
   *
   * Déclaré en **`consulter`** et non en `configurer` : c'est le manager qui
   * rédige sa demande à partir d'une fiche, et il ne tient pas le catalogue.
   */
  @Get(':id/pre-remplissage')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONSULTER)
  async preRemplissage(@Param('id') id: string): Promise<PreRemplissageDemandePoste> {
    return this.modeles.preRemplissage(this.identifiant(id));
  }

  @Post()
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONFIGURER)
  async creer(
    @Body(zodPipe(creerModelePosteSchema)) corps: CreerModelePosteInput,
    @Req() requete: Request,
  ): Promise<ModelePosteFiche> {
    return this.modeles.creer(corps, requete.auth?.userId ?? null);
  }

  @Patch(':id')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONFIGURER)
  async modifier(
    @Param('id') id: string,
    @Body(zodPipe(modifierModelePosteSchema)) corps: ModifierModelePosteInput,
    @Req() requete: Request,
  ): Promise<ModelePosteFiche> {
    return this.modeles.modifier(this.identifiant(id), corps, requete.auth?.userId ?? null);
  }

  @Post(':id/publier')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONFIGURER)
  async publier(@Param('id') id: string, @Req() requete: Request): Promise<ModelePosteFiche> {
    return this.modeles.publier(this.identifiant(id), requete.auth?.userId ?? null);
  }

  @Post(':id/archiver')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONFIGURER)
  async archiver(@Param('id') id: string, @Req() requete: Request): Promise<ModelePosteFiche> {
    return this.modeles.archiver(this.identifiant(id), requete.auth?.userId ?? null);
  }

  /** `CA-2` — enregistrer sur un modèle publié, c'est en tirer une version. */
  @Post(':id/versions')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONFIGURER)
  async versionner(@Param('id') id: string, @Req() requete: Request): Promise<ModelePosteFiche> {
    return this.modeles.nouvelleVersion(this.identifiant(id), requete.auth?.userId ?? null);
  }

  /** `CA-3` — une lignée neuve, indépendante et modifiable. */
  @Post(':id/dupliquer')
  @RequierePermission(PERMISSIONS.POSTES_MODELE_CONFIGURER)
  async dupliquer(
    @Param('id') id: string,
    @Body(zodPipe(dupliquerModelePosteSchema)) corps: DupliquerModelePosteInput,
    @Req() requete: Request,
  ): Promise<ModelePosteFiche> {
    return this.modeles.dupliquer(
      this.identifiant(id),
      corps.intitule,
      requete.auth?.userId ?? null,
    );
  }

  private identifiant(id: string): string {
    const resultat = idSchema.safeParse(id);
    if (!resultat.success) throw ApiException.notFound('modele_fiche_poste');
    return resultat.data;
  }
}

/**
 * `CA-7` — l'appelant peut-il écrire ?
 *
 * Par la **présence** de la permission, comme le budget de `HRP-106` : elle
 * n'est accordée ni au rôle Employé implicite ni au manager, si bien que la
 * tester ainsi ne répond pas « oui » à n'importe qui — ce que `HRP-062`
 * reprochait à une permission détenue par tout le monde en portée `propre`.
 * La portée, elle, n'a rien à découper : un catalogue n'est rattaché à aucun
 * dossier.
 */
function peutConfigurer(requete: Request): boolean {
  const droits = requete.auth?.rights;
  if (droits === undefined) return false;
  return grantedScope(droits, PERMISSIONS.POSTES_MODELE_CONFIGURER) !== undefined;
}
