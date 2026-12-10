import {
  CSV_BOM,
  PERMISSIONS,
  annulerVersementSchema,
  confirmerVersementSchema,
  dateFrancaise,
  exportPrimesSchema,
  ligneCsv,
  visibilitePrimesSchema,
  type AnnulerVersementInput,
  type ConfirmerVersementInput,
  type ExportPrimesInput,
  type HistoriquePrimes,
  type MesPrimes,
  type VersementPrime,
  type VisibilitePrimes,
} from '@hrp/shared';
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { LimiteExport } from '../common/rate-limit/limite-debit.decorator';
import { EmployeCourant } from '../moi/employe-courant.guard';
import { VersementPrimeService, type LigneExportPrime } from './versement.service';

const idSchema = z.string().uuid();

/**
 * Les en-têtes du fichier de paie (`CA-1`). Du contenu de fichier, pas de
 * l'interface : le fichier part vers un système de paie francophone, et ses
 * colonnes sont son contrat — elles ne se traduisent pas avec l'écran.
 */
const ENTETES_EXPORT = [
  'Matricule',
  'Nom',
  'Prénom',
  'Département',
  'Campagne',
  'Exercice',
  'Montant autorisé',
  'Devise',
  'Statut',
  'Date de versement',
] as const;

/**
 * `CA-2` — le vocabulaire exact, **dans le fichier aussi** : une prime
 * autorisée est « Autorisée », jamais « Payée ».
 */
const LIBELLE_STATUT_EXPORT: Readonly<Record<LigneExportPrime['statut'], string>> = {
  AUTORISEE: 'Autorisée',
  VERSEE: 'Versée',
};

/** Centimes → `1234,56` : le séparateur décimal d'un tableur francophone. */
function montantCsv(centimes: number): string {
  const euros = Math.trunc(centimes / 100);
  const reste = String(Math.abs(centimes % 100)).padStart(2, '0');
  return `${String(euros)},${reste}`;
}

function ligneExport(ligne: LigneExportPrime, devise: string): string {
  return ligneCsv([
    ligne.matricule,
    ligne.nom,
    ligne.prenom,
    ligne.departement,
    ligne.campagne,
    ligne.exercice,
    montantCsv(ligne.montantCentimes),
    devise,
    LIBELLE_STATUT_EXPORT[ligne.statut],
    dateFrancaise(ligne.verseeLe),
  ]);
}

function ecrire(reponse: Response, bloc: string): Promise<void> {
  if (reponse.write(bloc)) return Promise.resolve();
  return new Promise((resoudre) => reponse.once('drain', () => resoudre()));
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}

/**
 * Export et versement des primes (HRP-125, `EXI-PRI-05`).
 *
 * **Une permission par geste** (`HRP-017`) : exporter sort des montants
 * nominatifs (`primes.prime.exporter`, sensible), déclarer un versement est
 * un constat (`primes.prime.verser`), et régler la visibilité est une
 * décision de politique (`primes.politique.configurer`).
 */
@Controller('primes')
export class VersementPrimeController {
  constructor(
    private readonly versements: VersementPrimeService,
    private readonly audit: AuditService,
  ) {}

  /**
   * `CA-1`, `CA-7` — le fichier de paie, en flux (`HRP-042`, `HRP-097`).
   *
   * Consigné **après la dernière ligne mais avant `end()`** : un fichier
   * tronqué est un signal, un export sans trace n'en est pas un.
   */
  @Get('export')
  @RequierePermission(PERMISSIONS.PRIMES_PRIME_EXPORTER)
  @LimiteExport()
  async exporter(
    @Query(zodPipe(exportPrimesSchema)) filtre: ExportPrimesInput,
    @Req() requete: Request,
    @Res() reponse: Response,
  ): Promise<void> {
    const acteurId = acteur(requete);
    const devise = await this.versements.devise();
    const suffixe = filtre.exercice === undefined ? 'tous' : String(filtre.exercice);

    reponse.setHeader('Content-Type', 'text/csv; charset=utf-8');
    reponse.setHeader('Content-Disposition', `attachment; filename="primes-${suffixe}.csv"`);
    await ecrire(reponse, CSV_BOM + ligneCsv([...ENTETES_EXPORT]));

    const lignes = await this.versements.diffuserExport(filtre, (lot) =>
      ecrire(reponse, lot.map((ligne) => ligneExport(ligne, devise)).join('')),
    );

    await this.audit.consigner({
      action: AUDIT_ACTIONS.EXPORTER,
      resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
      resourceId: `export-${suffixe}`,
      actorUserId: acteurId,
      after: {
        lignes,
        exercice: filtre.exercice ?? null,
        statut: filtre.statut ?? null,
        colonnes: ENTETES_EXPORT.join(';'),
      },
      reason: 'export CSV des primes décidées',
    });

    reponse.end();
  }

  /** `CA-3` — déclarer le versement, date obligatoire. */
  @Post('recommandations/:id/versement')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PRIMES_PRIME_VERSER)
  async confirmer(
    @Param('id') id: string,
    @Body(zodPipe(confirmerVersementSchema)) corps: ConfirmerVersementInput,
    @Req() requete: Request,
  ): Promise<VersementPrime> {
    return this.versements.confirmer(idSchema.parse(id), corps, acteur(requete));
  }

  /** `CA-8` — annuler une confirmation erronée, motif obligatoire. */
  @Post('recommandations/:id/versement/annuler')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PRIMES_PRIME_VERSER)
  async annuler(
    @Param('id') id: string,
    @Body(zodPipe(annulerVersementSchema)) corps: AnnulerVersementInput,
    @Req() requete: Request,
  ): Promise<VersementPrime> {
    return this.versements.annuler(idSchema.parse(id), corps, acteur(requete));
  }

  /** `CA-4` — la politique de visibilité, en lecture. */
  @Get('visibilite')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONSULTER)
  async visibilite(): Promise<VisibilitePrimes> {
    return this.versements.visibilite();
  }

  /** `CA-4` — la politique de visibilité, réglée par qui configure les primes. */
  @Put('visibilite')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async modifierVisibilite(
    @Body(zodPipe(visibilitePrimesSchema)) corps: VisibilitePrimes,
    @Req() requete: Request,
  ): Promise<VisibilitePrimes> {
    return this.versements.modifierVisibilite(corps, acteur(requete));
  }
}

/**
 * `CA-5`, `CA-6` — l'onglet « Primes » de la fiche.
 *
 * `primes.recommandation.consulter`, la `prime.lire` de la spécification :
 * sans elle l'onglet n'est pas rendu (`ONGLETS_FICHE`) et l'appel direct
 * répond 403 par la garde — `CA-6` n'a pas une ligne de code ici.
 */
@Controller('employes')
export class HistoriquePrimesController {
  constructor(private readonly versements: VersementPrimeService) {}

  @Get(':id/primes')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER)
  async historique(@Param('id') id: string, @Req() requete: Request): Promise<HistoriquePrimes> {
    return this.versements.historique(idSchema.parse(id), acteur(requete));
  }
}

/**
 * `CA-4` — mes primes, sous `/moi/` et sans identifiant : le dossier vient
 * de la session (`HRP-068`, `RG-SEC-02`).
 */
@Controller('moi/primes')
export class MesPrimesController {
  constructor(private readonly versements: VersementPrimeService) {}

  @Get()
  @RequierePermission(PERMISSIONS.MOI_PRIMES_CONSULTER)
  async lire(@EmployeCourant() employeId: string): Promise<MesPrimes> {
    return this.versements.mesPrimes(employeId);
  }
}
