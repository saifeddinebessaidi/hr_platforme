import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import {
  CSV_BOM,
  COMPOSITIONS,
  PERMISSIONS,
  codeIndicateurSchema,
  compositionQuerySchema,
  ligneCsv,
  nomFichierExport,
  tableauDeBordSchema,
  type CodeIndicateur,
  type CompositionIndicateur,
  type EffectiveRights,
  type ResultatIndicateur,
  type SelecteurComposition,
  type SelecteurTableauDeBord,
  type TableauDeBord,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { LimiteExport } from '../common/rate-limit/limite-debit.decorator';
import { CompositionService } from './composition.service';
import { ligneCsvDe } from './csv-composition';
import { IndicateursService } from './indicateurs.service';

/**
 * Les indicateurs, côté RH (`HRP-095`, `EXI-REP-02`).
 *
 * **Deux portes, un moteur** — et la raison tient en une phrase : un endpoint
 * déclare **exactement une** permission (`HRP-017`), or le manager ne détient
 * que `rapports.equipe.consulter` et le responsable RH que
 * `rapports.rh.consulter`. Une route unique aurait dû choisir : la plus
 * ouverte aurait donné le tableau de bord d'entreprise à un manager, la plus
 * fermée lui aurait fermé le sien. Deux routes, un seul service, et un test
 * tient les deux chiffres face à face (`CA-6`).
 *
 * **Le périmètre vient de la porte empruntée.** La permission déclarée ici
 * est portée à l'entreprise pour les RH ; celle de l'autre porte est portée
 * sur l'équipe directe. L'extension `authz-scope` la traduit en condition de
 * requête (`HRP-017`), et c'est tout `CA-3` : rien à filtrer, rien à
 * paramétrer, et surtout rien que le client puisse choisir.
 *
 * **Le filtre de périmètre resserre, il n'élargit pas** (`HRP-096`).
 * `?departementId=` et `?siteId=` découpent **à l'intérieur** de la portée ;
 * il n'existe aucune valeur qui l'étende, et c'est ce qui permet à `CA-3` de
 * tenir alors même qu'un filtre existe. Le schéma est `.strict()` et refuse
 * tout autre paramètre plutôt que de l'ignorer (`HRP-072`, `HRP-081`) — un
 * sélecteur silencieusement écarté laisserait croire qu'il a servi.
 */
@Controller('rapports')
export class RapportsController {
  constructor(
    private readonly indicateurs: IndicateursService,
    private readonly composition: CompositionService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Le tableau de bord `REP-DSH-001` (`HRP-096`, `CA-1`).
   *
   * **Déclaré avant `indicateurs/:code`** : Nest essaie les routes dans
   * l'ordre de déclaration, et un chemin littéral placé après un paramètre
   * serait capté par lui.
   */
  @Get('tableau-de-bord')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async tableauDeBord(
    @Query(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<TableauDeBord> {
    return this.indicateurs.tableauDeBord(selecteur, droitsDe(requete));
  }

  /** Tous les indicateurs lisibles sur la période (`CA-1`). */
  @Get('indicateurs')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async liste(
    @Query(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<readonly ResultatIndicateur[]> {
    return this.indicateurs.calculerTous(selecteur, droitsDe(requete));
  }

  /** Un indicateur, avec sa définition, sa formule et sa période. */
  @Get('indicateurs/:code')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async un(
    @Param('code', zodPipe(codeIndicateurSchema)) code: CodeIndicateur,
    @Query(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<ResultatIndicateur> {
    return this.indicateurs.calculer(code, selecteur, droitsDe(requete));
  }

  /**
   * Les enregistrements qui composent le chiffre (`HRP-097`, `CA-2`).
   *
   * **Sous l'indicateur et non sur une route à part** : la composition n'a
   * pas d'existence sans lui, et `GET /rapports/:code` aurait été un second
   * chemin vers le détail déjà livré par `HRP-095` (écart assumé avec la
   * spécification — renommer un chemin testé et inscrit dans la suite de
   * sécurité n'ouvre rien, `HRP-079`, même arbitrage).
   */
  @Get('indicateurs/:code/composition')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async composer(
    @Param('code', zodPipe(codeIndicateurSchema)) code: CodeIndicateur,
    @Query(zodPipe(compositionQuerySchema)) requis: SelecteurComposition,
    @Req() requete: Request,
  ): Promise<CompositionIndicateur> {
    const { page, pageSize, ...selecteur } = requis;
    return this.composition.composer(code, selecteur, { page, pageSize }, droitsDe(requete));
  }

  /**
   * L'export CSV de la composition (`CA-3`, `CA-5`, `CA-7`).
   *
   * `@Res()` désactive la sérialisation de Nest, et c'est voulu : la réponse
   * part **en flux**, lot par lot, sans que le fichier existe jamais en
   * entier côté serveur (`HRP-042`).
   *
   * `rapports.rh.exporter` est une permission **sensible** (`HRP-042`) : son
   * refus part au journal d'audit par la garde, sans décorateur à poser ici
   * et à oublier ailleurs — c'est tout `CA-4`.
   */
  @Get('indicateurs/:code/export')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_EXPORTER)
  @LimiteExport()
  async exporter(
    @Param('code', zodPipe(codeIndicateurSchema)) code: CodeIndicateur,
    @Query(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
    @Res() reponse: Response,
  ): Promise<void> {
    const droits = droitsDe(requete);

    /*
     * **Préparé avant le premier octet** : permission, périmètre et seuil se
     * vérifient pendant que la réponse peut encore porter un code d'erreur.
     * Après l'en-tête, un refus n'aurait plus eu où s'écrire, et l'appelant
     * aurait reçu un 200 tronqué (`CA-6`).
     */
    const prepare = await this.composition.preparerExport(code, selecteur, droits);
    const colonnes = prepare.colonnes;

    reponse.setHeader('Content-Type', 'text/csv; charset=utf-8');
    reponse.setHeader('Content-Disposition', `attachment; filename="${nomFichierExport(code)}"`);

    // La marque d'ordre d'octets ouvre le fichier, et elle seule : un
    // tableur francophone lirait sinon l'UTF-8 comme du Latin-1 (`CA-5`).
    await ecrire(reponse, CSV_BOM + ligneCsv(colonnes.map((colonne) => colonne.entete)));

    const lignes = await this.composition.diffuser(code, prepare, (lot) =>
      // Un seul `write` par lot : cinq cents écritures de cinquante octets
      // sont cinq cents allers-retours vers le socket (`HRP-042`).
      ecrire(reponse, lot.map((ligne) => ligneCsvDe(ligne, colonnes)).join('')),
    );

    /*
     * Consigné **après l'écriture mais avant la fermeture**, et les deux
     * moitiés comptent (`HRP-042`). Après : le nombre de lignes est alors
     * réel. Avant : la traçabilité est systématique, donc un échec
     * d'écriture au journal doit tronquer le téléchargement — un fichier
     * tronqué est un signal, un export sans trace n'en est pas un.
     */
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.RAPPORT,
      resourceId: code,
      action: AUDIT_ACTIONS.EXPORTER,
      after: {
        indicateur: code,
        composition: COMPOSITIONS[code].type,
        lignes,
        colonnes: colonnes.map((colonne) => colonne.cle),
        // Aplatis plutôt qu'imbriqués : le journal transporte des valeurs
        // simples, et un objet y deviendrait une chaîne JSON illisible.
        periodeDebut: selecteur.debut,
        periodeFin: selecteur.fin,
        departementId: selecteur.departementId ?? null,
        siteId: selecteur.siteId ?? null,
      },
      reason: 'export CSV de la composition d’un indicateur',
    });

    reponse.end();
  }
}

/**
 * La même lecture, pour la population des managers (`CA-3`).
 *
 * Elle ne refait rien : mêmes paramètres, même service, même résultat — seule
 * la permission déclarée change, et avec elle la portée que l'extension pose
 * sur les dossiers. Écrire ici un filtre « mon équipe » aurait été le second
 * endroit où se tromper (`HRP-070`), et celui qu'on aurait fini par oublier
 * de mettre à jour.
 */
@Controller('rapports/equipe')
export class RapportsEquipeController {
  constructor(
    private readonly indicateurs: IndicateursService,
    private readonly composition: CompositionService,
  ) {}

  @Get('tableau-de-bord')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async tableauDeBord(
    @Query(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<TableauDeBord> {
    return this.indicateurs.tableauDeBord(selecteur, droitsDe(requete));
  }

  @Get('indicateurs')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async liste(
    @Query(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<readonly ResultatIndicateur[]> {
    return this.indicateurs.calculerTous(selecteur, droitsDe(requete));
  }

  @Get('indicateurs/:code')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async un(
    @Param('code', zodPipe(codeIndicateurSchema)) code: CodeIndicateur,
    @Query(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<ResultatIndicateur> {
    return this.indicateurs.calculer(code, selecteur, droitsDe(requete));
  }

  /**
   * La composition, pour un manager — **et pas d'export** (écart assumé).
   *
   * Il n'existe pas de `rapports.equipe.exporter`, et ce ticket n'en crée
   * pas : un export sort des lignes **nominatives** de la plateforme, et
   * `HRP-042` a posé que c'est une décision de responsable — le chargé RH
   * lui-même n'exporte pas l'annuaire. Un manager lit la composition de son
   * équipe à l'écran, où elle reste sous la portée et sous le seuil ; la
   * sortir en fichier se demande.
   */
  @Get('indicateurs/:code/composition')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async composer(
    @Param('code', zodPipe(codeIndicateurSchema)) code: CodeIndicateur,
    @Query(zodPipe(compositionQuerySchema)) requis: SelecteurComposition,
    @Req() requete: Request,
  ): Promise<CompositionIndicateur> {
    const { page, pageSize, ...selecteur } = requis;
    return this.composition.composer(code, selecteur, { page, pageSize }, droitsDe(requete));
  }
}

/**
 * Écrit un bloc en **respectant la contre-pression** (`HRP-042`).
 *
 * `write` rend `false` quand le tampon du socket est plein ; continuer sans
 * attendre `drain` remettrait en mémoire ce qu'on vient de sortir de la base,
 * et l'export « en flux » n'en serait plus un.
 */
function ecrire(reponse: Response, bloc: string): Promise<void> {
  if (reponse.write(bloc)) return Promise.resolve();
  return new Promise((resoudre) => reponse.once('drain', () => resoudre()));
}

/**
 * Les droits effectifs de l'appelant, tels que la session les a calculés.
 *
 * Ils sont déjà sur la requête (`HRP-016`) : les recharger ici doublerait la
 * lecture sans rien apprendre de plus, et ouvrirait l'écart entre ce que la
 * garde a vérifié et ce que le service vérifie ensuite.
 */
function droitsDe(requete: Request): EffectiveRights {
  const droits = requete.auth?.rights;
  if (!droits) throw ApiException.unauthenticated();
  return droits;
}
