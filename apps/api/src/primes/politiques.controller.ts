import {
  PERMISSIONS,
  dupliquerPolitiquePrimeSchema,
  enregistrerPolitiquePrimeSchema,
  listerPolitiquesPrimeSchema,
  populationPrimeSchema,
  simulerPrimeSchema,
  type DupliquerPolitiquePrimeInput,
  type EnregistrerPolitiquePrimeInput,
  type ListerPolitiquesPrimeInput,
  type PolitiquePrime,
  type PopulationPrime,
  type SimulationPrime,
  type SimulerPrimeInput,
} from '@hrp/shared';
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { PolitiquesPrimeService } from './politiques.service';
import { SimulationPrimeService } from './simulation.service';

const idSchema = z.string().uuid();

const changerStatutSchema = z.object({ statut: z.enum(['ACTIVE', 'ARCHIVEE']) }).strict();

/**
 * Politiques de primes (`HRP-117`, `EXI-PRI-01`).
 *
 * **Deux permissions, deux populations** (`HRP-034`, `HRP-077`, `HRP-109`,
 * `HRP-113`) : `primes.politique.consulter` ouvre le catalogue — c'est ce
 * qu'un auditeur vient lire devant une recommandation contestée —,
 * `primes.politique.configurer` autorise à écrire. Le responsable RH ne
 * détient **ni l'une ni l'autre** : la matrice produit classe la politique
 * de primes « Si autorisé », et `HRP-018` en a tiré qu'elle relève d'une
 * autorisation nominative et non du rôle. Un rôle personnalisé la lui
 * accordera (`HRP-098`).
 *
 * **Aucun `DELETE`** : une politique s'archive (`HRP-033`, `HRP-109`). Deux
 * gestes pour le même résultat auraient laissé choisir celui qui perd la
 * trace.
 *
 * **`PUT` et non `PATCH`** : le jeu s'envoie en entier (`HRP-024`,
 * `HRP-098`, `HRP-110`), et le barème n'a de sens que comme un tout —
 * ajouter une tranche sans retoucher ses voisines ouvre exactement le
 * recouvrement que `CA-2` refuse.
 *
 * **Aucune entrée de menu ici** : l'écran est `HRP-118` (`PRI-POL-001`), et
 * c'est lui qui la posera (`HRP-090`, `HRP-106`, même attente).
 */
@Controller('primes/politiques')
export class PolitiquesPrimeController {
  constructor(
    private readonly politiques: PolitiquesPrimeService,
    private readonly simulation: SimulationPrimeService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONSULTER)
  async lister(
    @Query(zodPipe(listerPolitiquesPrimeSchema)) requete: ListerPolitiquesPrimeInput,
  ): Promise<PolitiquePrime[]> {
    return this.politiques.lister(requete.archivees);
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONSULTER)
  async lire(@Param('id') id: string): Promise<PolitiquePrime> {
    return this.politiques.lire(this.identifiant(id));
  }

  /** `CA-4` — les versions d'une lignée : une recommandation cite la sienne. */
  @Get(':id/versions')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONSULTER)
  async versions(@Param('id') id: string): Promise<PolitiquePrime[]> {
    return this.politiques.versions(this.identifiant(id));
  }

  /**
   * `HRP-118`, `CA-1` — le coût de la politique **telle qu'elle est saisie**.
   *
   * Déclarée en `configurer` et non en `consulter` : le geste est celui de
   * quelqu'un qui construit une politique, et l'agrégat expose la **masse
   * salariale** d'un périmètre — `consulter` est le droit de lecture de
   * l'auditeur, qui vient vérifier quel barème s'appliquait en mars et n'a
   * pas à en dériver des montants (`CA-5`). Le seuil de ré-identification
   * ferme le reste (`HRP-095`).
   *
   * **Aucun identifiant de politique** (écart assumé avec
   * `POST :id/simuler`) : il aurait fallu enregistrer avant de pouvoir
   * simuler, c'est-à-dire appliquer avant de vérifier.
   */
  @Post('simuler')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async simuler(
    @Body(zodPipe(simulerPrimeSchema)) corps: SimulerPrimeInput,
  ): Promise<SimulationPrime> {
    return this.simulation.simuler(corps);
  }

  /** `CA-6` — la population éligible, comptée en direct pendant la saisie. */
  @Post('population')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async compterEligibles(
    @Body(zodPipe(populationPrimeSchema)) corps: PopulationPrime,
  ): Promise<{ eligibles: number }> {
    return this.simulation.compterEligibles(corps);
  }

  @Post()
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async creer(
    @Body(zodPipe(enregistrerPolitiquePrimeSchema)) corps: EnregistrerPolitiquePrimeInput,
    @Req() requete: Request,
  ): Promise<PolitiquePrime> {
    return this.politiques.creer(corps, this.acteur(requete));
  }

  @Put(':id')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async modifier(
    @Param('id') id: string,
    @Body(zodPipe(enregistrerPolitiquePrimeSchema)) corps: EnregistrerPolitiquePrimeInput,
    @Req() requete: Request,
  ): Promise<PolitiquePrime> {
    return this.politiques.modifier(this.identifiant(id), corps, this.acteur(requete));
  }

  /** `CA-4` — en tirer une version : la lignée reste, le barème repart. */
  @Post(':id/versions')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async versionner(
    @Param('id') id: string,
    @Body(zodPipe(enregistrerPolitiquePrimeSchema)) corps: EnregistrerPolitiquePrimeInput,
    @Req() requete: Request,
  ): Promise<PolitiquePrime> {
    return this.politiques.versionner(this.identifiant(id), corps, this.acteur(requete));
  }

  /** Dupliquer : une lignée **neuve**, jamais une version (`HRP-098`). */
  @Post(':id/dupliquer')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async dupliquer(
    @Param('id') id: string,
    @Body(zodPipe(dupliquerPolitiquePrimeSchema)) corps: DupliquerPolitiquePrimeInput,
    @Req() requete: Request,
  ): Promise<PolitiquePrime> {
    return this.politiques.dupliquer(this.identifiant(id), corps.nom, this.acteur(requete));
  }

  @Post(':id/statut')
  @RequierePermission(PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER)
  async changerStatut(
    @Param('id') id: string,
    @Body(zodPipe(changerStatutSchema)) corps: { statut: 'ACTIVE' | 'ARCHIVEE' },
    @Req() requete: Request,
  ): Promise<PolitiquePrime> {
    return this.politiques.changerStatut(this.identifiant(id), corps.statut, this.acteur(requete));
  }

  private identifiant(id: string): string {
    const resultat = idSchema.safeParse(id);
    if (!resultat.success) throw ApiException.notFound('politique_prime');
    return resultat.data;
  }

  /**
   * L'appelant, tel que la session l'a établi.
   *
   * La garde a déjà exigé une session et une permission : ce refus ne tombe
   * donc jamais en pratique, il existe pour que le type ne mente pas.
   */
  private acteur(requete: Request): string {
    const userId = requete.auth?.userId;
    if (!userId) throw ApiException.forbidden();
    return userId;
  }
}
