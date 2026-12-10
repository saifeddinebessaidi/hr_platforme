import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import {
  CSV_BOM,
  NOM_FICHIER_EXPORT,
  PERMISSIONS,
  annuaireQuerySchema,
  colonnesExport,
  exportAnnuaireQuerySchema,
  grantedScope,
  type AnnuaireQuery,
  type DroitsExport,
  type ExportAnnuaireQuery,
  type FicheAnnuaire,
  type Paginated,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { LimiteExport } from '../common/rate-limit/limite-debit.decorator';
import { AnnuaireService, enteteCsv } from './annuaire.service';

/**
 * Annuaire des employés — écran `EMP-DIR-001` (HRP-041).
 *
 * **Une racine à part, et non `GET /employes`** que la spécification
 * proposait. La raison est structurelle : une route déclare exactement une
 * permission (`HRP-017`), et les deux lectures n'ont pas la même. `GET
 * /employes` exige `employes.fiche.consulter`, qu'un salarié n'a pas ; et la
 * lui accorder ne suffirait pas, puisque sa portée `propre` réduirait la liste
 * à lui-même. Deux ressources différentes, deux racines.
 */
@Controller('annuaire')
export class AnnuaireController {
  constructor(
    private readonly annuaire: AnnuaireService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.EMPLOYES_ANNUAIRE_CONSULTER)
  async rechercher(
    @Query(zodPipe(annuaireQuerySchema)) query: AnnuaireQuery,
  ): Promise<Paginated<FicheAnnuaire>> {
    return this.annuaire.rechercher(query);
  }

  /**
   * Export CSV de l'annuaire filtré (`HRP-042`).
   *
   * Sur la racine de l'annuaire et non sur `/employes/export` : c'est **cette
   * liste** que l'on exporte, avec ses filtres et son ordre, et séparer les
   * deux inviterait à les faire diverger.
   *
   * `@Res()` désactive la sérialisation de Nest, et c'est voulu : la réponse
   * part **en flux** (`CA-5`), lot par lot, sans que le fichier existe jamais
   * en entier côté serveur.
   */
  @Get('export')
  @RequierePermission(PERMISSIONS.EMPLOYES_ANNUAIRE_EXPORTER)
  @LimiteExport()
  async exporter(
    @Query(zodPipe(exportAnnuaireQuerySchema)) filtres: ExportAnnuaireQuery,
    @Req() requete: Request,
    @Res() reponse: Response,
  ): Promise<void> {
    const droits = droitsExport(requete);

    reponse.setHeader('Content-Type', 'text/csv; charset=utf-8');
    reponse.setHeader('Content-Disposition', `attachment; filename="${NOM_FICHIER_EXPORT}"`);

    const colonnes = colonnesExport(droits);
    // La marque d'ordre d'octets ouvre le fichier, et elle seule : un tableur
    // francophone lirait sinon l'UTF-8 comme du Latin-1 (`CA-6`).
    await ecrire(reponse, CSV_BOM + enteteCsv(colonnes));

    const lignes = await this.annuaire.exporter(filtres, droits, (bloc) => ecrire(reponse, bloc));

    // Consigné **après l'écriture mais avant la fermeture**, et les deux
    // moitiés comptent. Après : le nombre de lignes est alors réel, là où une
    // trace écrite d'avance mentirait si la connexion se coupait en route.
    // Avant : la traçabilité est systématique (DoD), donc un échec
    // d'écriture au journal doit interrompre le téléchargement — un fichier
    // tronqué est un signal, un export sans trace n'en est pas un.
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.ANNUAIRE,
      action: AUDIT_ACTIONS.EXPORTER,
      after: {
        lignes,
        colonnes: colonnes.map((colonne) => colonne.cle),
        // Aplatis plutôt qu'imbriqués : le journal transporte des valeurs
        // simples, et un objet y deviendrait une chaîne JSON illisible à la
        // relecture.
        tri: `${filtres.tri} ${filtres.sens}`,
        recherche: filtres.recherche ?? null,
        departementId: filtres.departementId ?? null,
        siteId: filtres.siteId ?? null,
        managerId: filtres.managerId ?? null,
      },
      reason: 'export CSV de l’annuaire',
    });

    reponse.end();
  }
}

/**
 * Écrit un bloc en **respectant la contre-pression**.
 *
 * `write` rend `false` quand le tampon du socket est plein ; continuer sans
 * attendre `drain` remettrait en mémoire ce qu'on vient de sortir de la base,
 * et l'export « en flux » n'en serait plus un (`CA-5`).
 */
function ecrire(reponse: Response, bloc: string): Promise<void> {
  if (reponse.write(bloc)) return Promise.resolve();
  return new Promise((resoudre) => reponse.once('drain', () => resoudre()));
}

/**
 * Droits de lecture de l'appelant, lus sur les droits effectifs de la requête.
 *
 * La garde les a résolus une fois ; les relire ouvrirait la porte à deux
 * réponses différentes dans la même requête.
 */
function droitsExport(requete: Request): DroitsExport {
  const droits = requete.auth?.rights;
  const detient = (permission: string): boolean =>
    droits !== undefined && grantedScope(droits, permission as never) !== undefined;

  return {
    fiche: detient(PERMISSIONS.EMPLOYES_FICHE_CONSULTER),
    coordonnees: detient(PERMISSIONS.EMPLOYES_COORDONNEES_CONSULTER),
    salaire: detient(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER),
  };
}
