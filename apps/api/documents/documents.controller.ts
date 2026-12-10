import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  deposerDocumentSchema,
  grantedScope,
  type ConsultationDocument,
  type DeposerDocumentInput,
  type DocumentFiche,
  type LienSigne,
} from '@hrp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { LiensFichiers } from '../fichiers/liens-fichiers.service';
import { DocumentsService, type DroitsDocuments } from './documents.service';

/**
 * Écran `EMP-DOC-001` — documents de l'employé (HRP-045).
 *
 * Les endpoints de lecture déclarent `moi.document.consulter`, que **tout le
 * monde détient** par le rôle Employé implicite. Le marqueur n'est pas pour
 * autant décoratif : il dit que cet endpoint n'est pas public, et il ouvre la
 * porte la plus étroite — « au moins lire ses propres documents ». Ce qui
 * décide vraiment est la **relation au dossier**, calculée par le service, et
 * un document hors du périmètre répond 404 (`CA-5`).
 *
 * Le dépôt, la suppression et l'historique de consultation, eux, ont chacun
 * une permission bien à eux : ce sont des gestes RH.
 */

const idDocumentSchema = z.uuid();

@Controller()
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly liens: LiensFichiers,
  ) {}

  /**
   * **Mes** documents (`CA-1`).
   *
   * Une route à part, et non `/employes/<mon id>/documents` : l'employé ne
   * connaît pas l'identifiant de son dossier — il connaît son compte. Le lui
   * faire découvrir pour lire son propre contrat serait un détour inutile, et
   * une occasion d'essayer celui du voisin.
   */
  @Get('moi/documents')
  @RequierePermission(PERMISSIONS.MOI_DOCUMENT_CONSULTER)
  async miens(@Req() requete: Request): Promise<DocumentFiche[]> {
    return this.documents.lesMiens(droitsDe(requete));
  }

  /** Les documents d'un dossier, filtrés par la relation (`CA-1`, `CA-2`). */
  @Get('employes/:id/documents')
  @RequierePermission(PERMISSIONS.MOI_DOCUMENT_CONSULTER)
  async lister(
    @Param('id', zodPipe(idDocumentSchema)) employeId: string,
    @Req() requete: Request,
  ): Promise<DocumentFiche[]> {
    return this.documents.lister(employeId, droitsDe(requete));
  }

  /**
   * Émet un lien de téléchargement **et consigne la consultation** (`CA-3`).
   *
   * Les deux dans le même geste, et c'est voulu : un lien émis est un document
   * ouvert. Attendre le téléchargement effectif laisserait hors de
   * l'historique quiconque demande un lien sans le suivre — alors qu'il a déjà
   * obtenu de quoi lire le document.
   */
  @Post('documents/:id/lien')
  @RequierePermission(PERMISSIONS.MOI_DOCUMENT_CONSULTER)
  async emettreUnLien(
    @Param('id', zodPipe(idDocumentSchema)) id: string,
    @Req() requete: Request,
  ): Promise<LienSigne> {
    // Lève 404 si l'appelant n'y a pas droit, et consigne la tentative.
    const document = await this.documents.lire(id, droitsDe(requete));

    await this.documents.consignerUneConsultation(document, requete.ip ?? null);
    return this.liens.pour(await this.documents.fichierDe(id), requete);
  }

  /** `CA-4` — l'historique complet, réservé aux RH. */
  @Get('documents/:id/consultations')
  @RequierePermission(PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER)
  async consultations(
    @Param('id', zodPipe(idDocumentSchema)) id: string,
    @Req() requete: Request,
  ): Promise<ConsultationDocument[]> {
    // Le document doit être lisible de l'appelant : son historique n'est pas
    // une porte dérobée vers l'existence d'un document.
    await this.documents.lire(id, droitsDe(requete));
    return this.documents.consultations(id);
  }

  @Post('documents')
  @RequierePermission(PERMISSIONS.EMPLOYES_DOCUMENT_DEPOSER)
  async deposer(
    @Body(zodPipe(deposerDocumentSchema)) body: DeposerDocumentInput,
  ): Promise<DocumentFiche> {
    return this.documents.deposer(body);
  }

  @Delete('documents/:id')
  @HttpCode(204)
  @RequierePermission(PERMISSIONS.EMPLOYES_DOCUMENT_SUPPRIMER)
  async supprimer(@Param('id', zodPipe(idDocumentSchema)) id: string): Promise<void> {
    await this.documents.supprimer(id);
  }
}

/**
 * Droits de lecture de l'appelant, lus **une fois** sur la requête.
 *
 * La garde les a résolus ; les relire ouvrirait la porte à deux réponses
 * différentes dans la même requête.
 */
/**
 * Les droits documentaires de l'appelant.
 *
 * **Exporté** depuis `HRP-069` : l'agrégat de Mon espace montre les mêmes
 * documents que cet écran, et les recalculer autrement aurait fait deux
 * visibilités — un responsable RH aurait vu sur son accueil autre chose que
 * dans son dossier.
 */
export function droitsDe(requete: Request): DroitsDocuments {
  const droits = requete.auth?.rights;
  const detient = (permission: string): boolean =>
    droits !== undefined && grantedScope(droits, permission as never) !== undefined;

  return {
    tous: detient(PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER),
    equipe: detient(PERMISSIONS.EMPLOYES_DOCUMENT_EQUIPE_CONSULTER),
    userId: requete.auth?.userId ?? null,
  };
}
