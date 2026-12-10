import { Injectable } from '@nestjs/common';
import {
  formulaireMesInformations,
  valeursLisibles,
  type EmployeFiche,
  type MesInformations,
  type ModifierMesInformationsInput,
  type RattachementsAffiches,
  type ValeurChamp,
} from '@hrp/shared';
import { EmployesService } from '../employes/employes.service';
import { ChampsService } from '../organisation/champs.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Mes informations — écran `EMP-ESP-002` (HRP-070, `EXI-ESP-02`).
 *
 * Ce service **n'a aucune règle à lui**, et c'est l'essentiel du ticket.
 *
 * **L'écriture passe par `EmployesService.modifier`**, celle-là même qu'un
 * gestionnaire RH emprunte. Un second chemin d'écriture aurait fini par ne
 * pas tenir l'historique professionnel (`HRP-043`), par ne pas auditer de la
 * même façon ou par ne pas valider les champs personnalisés — le genre
 * d'écart qui se découvre le jour où l'on compare deux dossiers.
 *
 * **Le refus vient de la garde**, pas d'ici : `ChampsEmployeGuard`
 * (`HRP-035`) tranche sur la requête, avant toute validation de corps, et
 * répond **403** avec son entrée au journal (`TST-002`). Refaire ce contrôle
 * ici aurait fait deux endroits où se tromper, et l'un des deux aurait fini
 * par être le seul consulté.
 *
 * **La lecture n'est pas projetée comme une fiche RH.** Sur son propre
 * dossier, l'employé voit ses coordonnées : `employes.coordonnees.consulter`
 * répond à la question « qui, dans l'entreprise, lit l'adresse d'autrui »
 * (`HRP-040`), pas à « ai-je le droit de lire la mienne ». C'est la
 * **relation** qui autorise — même arbitrage que les documents de `HRP-045`,
 * et la garde de `HRP-068` garantit qu'il n'y a pas d'autre dossier en vue.
 *
 * Les **champs personnalisés sensibles**, eux, restent retirés : `HRP-035` le
 * dit en toutes lettres — un champ sensible ne s'ouvre pas à l'employé, « qui
 * ne pourrait pas le relire ». Les laisser paraître ici aurait démenti la
 * raison pour laquelle on refuse de les lui confier.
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
   * Enregistre une modification (`CA-4`, `CA-6`).
   *
   * Rend la **vue complète** et non le seul dossier : l'écran se reconstruit
   * sur la réponse, et lui faire relire la configuration dans un second appel
   * l'aurait laissé, le temps d'un aller-retour, afficher des champs ouverts
   * selon un état périmé.
   *
   * Aucune trace n'est écrite ici : `modifier` consigne l'avant et l'après
   * champ par champ, avec l'employé pour acteur — il est l'auteur de la
   * requête, et l'acteur est celui de la session (`HRP-026`).
   */
  async modifier(
    employeId: string,
    saisie: ModifierMesInformationsInput,
    peutLireSensible: boolean,
  ): Promise<MesInformations<EmployeFiche>> {
    const dossier = await this.employes.modifier(employeId, saisie);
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
    const [perimetre, tous, rattachements] = await Promise.all([
      this.champs.perimetreEmploye(),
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
      sections: formulaireMesInformations(perimetre, lisibles),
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
        site: { select: { name: true } },
        grade: { select: { name: true } },
        manager: { select: { firstName: true, lastName: true } },
      },
    });

    return {
      departement: ligne?.department.name ?? null,
      site: ligne?.site.name ?? null,
      grade: ligne?.grade?.name ?? null,
      manager: ligne?.manager ? `${ligne.manager.firstName} ${ligne.manager.lastName}` : null,
    };
  }
}
