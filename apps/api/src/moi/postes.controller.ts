import {
  PERMISSIONS,
  candidatureInterneSchema,
  idModeleSchema,
  type CandidatureInterneInput,
  type MaCandidature,
  type MesCandidatures,
  type PosteOuvertInterne,
  type PostesOuvertsInternes,
} from '@hrp/shared';
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { CandidatureInterneService } from '../postes/candidature.service';
import { EmployeCourant } from './employe-courant.guard';

/**
 * Postes ouverts en interne — écran `POS-INT-001` (HRP-112, `EXI-POS-05`).
 *
 * **Sous `/moi/` et nulle part ailleurs**, et c'est tout `CA-7` : la garde de
 * `HRP-068` refuse tout identifiant d'employé sur ces routes, si bien que
 * « les candidatures d'un collègue » n'est pas une question que ces endpoints
 * savent poser. Le dossier vient de la session, l'identifiant qui voyage est
 * celui du **poste**, et il s'appelle `posteId` — un `:id` nu sous `/moi/`
 * est refusé par le filet de `HRP-068`, et il a raison : non nommé, un
 * identifiant y désigne forcément la personne (`HRP-090`, même correction).
 *
 * **`postes.candidature.soumettre`, et non `postes.demande.consulter`** : la
 * permission désigne ici la population exacte — ceux qui peuvent postuler —,
 * elle rend l'entrée de menu honnête (`HRP-031`) et elle laisse le pilotage
 * des postes (`POS-LST-001`, `HRP-108`) à `consulter`, qui décrit une autre
 * population. C'est l'arbitrage de `HRP-065`, `HRP-081` et `HRP-107`, repris
 * tel quel.
 *
 * **Elle est déclarée aussi sur les lectures.** Un salarié ne « consulte »
 * pas un poste interne par curiosité : l'écran existe pour qu'il postule, et
 * ouvrir la liste à qui ne le peut pas aurait été une vitrine sans porte.
 */
@Controller('moi/postes')
export class MesPostesController {
  constructor(private readonly candidatures: CandidatureInterneService) {}

  /** `CA-1`, `CA-2`, `CA-6` — la liste, mon score, et où en sont mes dépôts. */
  @Get()
  @RequierePermission(PERMISSIONS.POSTES_CANDIDATURE_SOUMETTRE)
  async lister(@EmployeCourant() employeId: string): Promise<PostesOuvertsInternes> {
    return this.candidatures.postesOuverts(employeId);
  }

  @Get(':posteId')
  @RequierePermission(PERMISSIONS.POSTES_CANDIDATURE_SOUMETTRE)
  async lire(
    @EmployeCourant() employeId: string,
    @Param('posteId', zodPipe(idModeleSchema)) posteId: string,
  ): Promise<PosteOuvertInterne> {
    return this.candidatures.lePoste(employeId, posteId);
  }

  /**
   * `CA-3`, `CA-4`, `CA-8` — postuler.
   *
   * **Aucun seuil de score n'est consulté** : le refus vient de
   * `refusDeCandidature`, qui n'en connaît pas (`RG-POS-02`).
   */
  @Post(':posteId/candidature')
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.POSTES_CANDIDATURE_SOUMETTRE)
  async postuler(
    @EmployeCourant() employeId: string,
    @Param('posteId', zodPipe(idModeleSchema)) posteId: string,
    @Body(zodPipe(candidatureInterneSchema)) corps: CandidatureInterneInput,
    @Req() requete: Request,
  ): Promise<MaCandidature> {
    return this.candidatures.postuler(employeId, posteId, corps, requete.auth?.userId ?? null);
  }
}

/**
 * `CA-6` — « quand l'employé consulte son espace, alors il suit son statut ».
 *
 * Une ressource **à part** de la liste des postes, et non un champ de plus :
 * une candidature survit à la fermeture du poste, et la chercher dans une
 * liste de postes ouverts reviendrait à la perdre le jour où le recrutement
 * se termine.
 */
@Controller('moi/candidatures')
export class MesCandidaturesController {
  constructor(private readonly candidatures: CandidatureInterneService) {}

  @Get()
  @RequierePermission(PERMISSIONS.POSTES_CANDIDATURE_SOUMETTRE)
  async lister(@EmployeCourant() employeId: string): Promise<MesCandidatures> {
    return this.candidatures.mesCandidatures(employeId);
  }
}
