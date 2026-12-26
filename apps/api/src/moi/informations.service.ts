import { Injectable } from '@nestjs/common';
import {
  formulaireMesInformations,
  valeursLisibles,
  type EmployeFiche,
  type MesInformations,
  type PerimetreModifiableEmploye,
  type RattachementsAffiches,
  type ValeurChamp,
} from '@hrp/shared';
import { EmployesService } from '../employes/employes.service';
import { ChampsService } from '../organisation/champs.service';
import { PrismaService } from '../prisma/prisma.service';

/** Rien n'est ouvert à l'employé : son dossier se consulte, il ne s'écrit pas. */
const AUCUN_CHAMP_OUVERT: PerimetreModifiableEmploye = {
  champsStandard: [],
  champsPersonnalises: [],
};

/**
 * Mes informations — écran `EMP-ESP-002` (HRP-070, `EXI-ESP-02`), en lecture
 * seule depuis le retour produit de décembre 2026.
 *
 * **La lecture n'est pas projetée comme une fiche RH.** Sur son propre
 * dossier, l'employé voit ses coordonnées : `employes.coordonnees.consulter`
 * répond à « qui lit l'adresse d'autrui » (`HRP-040`), pas à « ai-je le droit
 * de lire la mienne ». Les champs personnalisés **sensibles** restent retirés.
 */
@Injectable()
export class MesInformationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly employes: EmployesService,
    private readonly champs: ChampsService,
  ) {}

  async lire(employeId: string, peutLireSensible: boolean): Promise<MesInformations<EmployeFiche>> {
    const dossier = await this.employes.lire(employeId);
    return this.vue(dossier, peutLireSensible);
  }

  /**
   * Le dossier et le formulaire, assemblés.
   *
   * **Les champs archivés sont chargés eux aussi** pour le retrait des
   * valeurs sensibles : un dossier garde la valeur d'un champ qu'on a cessé
   * de proposer, et ne lire que les champs actifs laisserait passer celle
   * d'un champ sensible archivé (`HRP-040`).
   */
  private async vue(
    dossier: EmployeFiche,
    peutLireSensible: boolean,
  ): Promise<MesInformations<EmployeFiche>> {
    const [tous, rattachements] = await Promise.all([
      this.champs.listerChamps(true, true),
      this.rattachements(dossier.id),
    ]);

    const lisibles = tous.filter((champ) => peutLireSensible || !champ.sensible);

    return {
      employe: {
        ...dossier,
        champsPersonnalises: valeursLisibles(
          dossier.champsPersonnalises as Record<string, ValeurChamp>,
          tous,
          peutLireSensible,
        ),
      },
      rattachements,
      sections: formulaireMesInformations(AUCUN_CHAMP_OUVERT, lisibles),
    };
  }

  /**
   * Les rattachements en **libellés**, lus en une requête.
   *
   * En une requête et non quatre : les relations se chargent avec le dossier,
   * et c'est le seul N+1 possible sur cet écran (`HRP-069`, même arbitrage
   * pour l'équipe).
   */
  private async rattachements(employeId: string): Promise<RattachementsAffiches> {
    const ligne = await this.prisma.db.employee.findUnique({
      where: { id: employeId },
      select: {
        department: { select: { name: true } },
        team: { select: { name: true } },
        site: { select: { name: true } },
        grade: { select: { name: true } },
        manager: { select: { firstName: true, lastName: true } },
      },
    });

    return {
      departement: ligne?.department.name ?? null,
      equipe: ligne?.team?.name ?? null,
      site: ligne?.site.name ?? null,
      grade: ligne?.grade?.name ?? null,
      manager: ligne?.manager ? `${ligne.manager.firstName} ${ligne.manager.lastName}` : null,
    };
  }
}
