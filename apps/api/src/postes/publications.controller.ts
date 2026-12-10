import {
  PERMISSIONS,
  cloturerPublicationSchema,
  enregistrerPublicationSchema,
  prolongerPublicationSchema,
  type CloturerPublicationInput,
  type EnregistrerPublicationInput,
  type ProlongerPublicationInput,
  type PublicationExterne,
  type SuiviPublications,
} from '@hrp/shared';
import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import type { ActeurAutorise } from '../authz/scope.service';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { PublicationsService } from './publications.service';

/**
 * Suivi de publication externe — `POS-EXT-001` (`HRP-114`, `EXI-POS-06`,
 * `RG-POS-03`).
 *
 * **Deux permissions et non une** (`HRP-034`, `HRP-077`, `HRP-109`, même
 * partage) : `postes.publication.consulter` ouvre le suivi — un manager y
 * lit où son poste est publié, un auditeur relit après coup —,
 * `postes.publication.configurer` autorise à publier, prolonger et clôturer.
 * C'est ce que dit la matrice de la documentation : « Manager : voir statut,
 * Auditeur : lecture ».
 *
 * **La publication a sa permission et non `postes.demande.gerer`**, alors
 * qu'elle franchit le geste `ouvrir_externe` : l'endpoint déclare
 * exactement un marqueur (`HRP-017`), et c'est celui qui décrit le geste
 * qu'on vient faire. Les deux sont attribuées ensemble aux mêmes rôles —
 * `role-matrix.test.ts` le fige —, et les disjoindre un jour est une
 * décision que la matrice rendra visible plutôt que silencieuse.
 *
 * **Les offres vivent sous leur poste** (`/postes/demandes/:id/publications`)
 * et non à la racine : une offre n'existe pas « en général », et le poste est
 * ce que la portée sait filtrer (`HRP-092`, `HRP-111`, même rangement).
 */
@Controller('postes/demandes/:demandeId/publications')
export class PublicationsController {
  constructor(private readonly publications: PublicationsService) {}

  /** `CA-3`, `CA-5` — les offres du poste, avec leur signalement. */
  @Get()
  @RequierePermission(PERMISSIONS.POSTES_PUBLICATION_CONSULTER)
  async suivi(
    @Param('demandeId') demandeId: string,
    @Req() requete: Request,
  ): Promise<SuiviPublications> {
    return this.publications.suivi(this.identifiant(demandeId), this.acteur(requete));
  }

  /**
   * `CA-1`, `CA-2`, `CA-3`, `CA-6`, `CA-7`, `TST-020` — enregistrer une
   * publication, ce qui **est** l'ouverture externe quand elle n'a pas eu
   * lieu.
   */
  @Post()
  @RequierePermission(PERMISSIONS.POSTES_PUBLICATION_CONFIGURER)
  async publier(
    @Param('demandeId') demandeId: string,
    @Body(zodPipe(enregistrerPublicationSchema)) corps: EnregistrerPublicationInput,
    @Req() requete: Request,
  ): Promise<PublicationExterne> {
    return this.publications.publier(this.identifiant(demandeId), corps, this.acteur(requete));
  }

  /** `CA-4`, `RG-POS-03` — clôturer est un geste manuel, jamais déduit. */
  @Post(':publicationId/cloturer')
  @RequierePermission(PERMISSIONS.POSTES_PUBLICATION_CONFIGURER)
  async cloturer(
    @Param('demandeId') demandeId: string,
    @Param('publicationId') publicationId: string,
    @Body(zodPipe(cloturerPublicationSchema)) corps: CloturerPublicationInput,
    @Req() requete: Request,
  ): Promise<PublicationExterne> {
    return this.publications.cloturer(
      this.identifiant(demandeId),
      this.identifiant(publicationId),
      corps,
      this.acteur(requete),
    );
  }

  /** Prolonger une offre encore en ligne : une seule date bouge. */
  @Post(':publicationId/prolonger')
  @RequierePermission(PERMISSIONS.POSTES_PUBLICATION_CONFIGURER)
  async prolonger(
    @Param('demandeId') demandeId: string,
    @Param('publicationId') publicationId: string,
    @Body(zodPipe(prolongerPublicationSchema)) corps: ProlongerPublicationInput,
    @Req() requete: Request,
  ): Promise<PublicationExterne> {
    return this.publications.prolonger(
      this.identifiant(demandeId),
      this.identifiant(publicationId),
      corps,
      this.acteur(requete),
    );
  }

  /** Un identifiant mal formé **n'existe pas** : 404, jamais 400. */
  private identifiant(id: string): string {
    const resultat = z.uuid().safeParse(id);
    if (!resultat.success) throw ApiException.notFound('demande_poste');
    return resultat.data;
  }

  private acteur(requete: Request): ActeurAutorise {
    const auth = requete.auth;
    if (!auth) throw ApiException.forbidden();
    return { userId: auth.userId, tenantId: auth.tenantId ?? null, rights: auth.rights };
  }
}
