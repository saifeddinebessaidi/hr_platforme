import { Injectable } from '@nestjs/common';
import { champsLisibles, type ChampPersonnaliseFiche } from '@hrp/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Champs personnalisés — **lecture seule** (retour produit, décembre 2026).
 *
 * La fonction a été retirée : on ne déclare plus de champ, et l'employé
 * n'écrit plus rien sur son dossier. Ce qui reste ici sert les dossiers qui
 * portent déjà des valeurs : les valider à l'écriture, et retirer celles d'un
 * champ sensible à qui n'a pas le droit de les lire (`HRP-035`, CA-5).
 */
@Injectable()
export class ChampsService {
  constructor(private readonly prisma: PrismaService) {}

  async listerChamps(
    inclureArchives: boolean,
    peutLireSensible: boolean,
  ): Promise<ChampPersonnaliseFiche[]> {
    const lignes = await this.prisma.db.customField.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ displayOrder: 'asc' }, { code: 'asc' }],
    });
    return champsLisibles(lignes.map(fiche), peutLireSensible);
  }
}

function fiche(ligne: {
  id: string;
  code: string;
  label: string;
  type: string;
  required: boolean;
  sensitive: boolean;
  employeeEditable: boolean;
  options: string[];
  displayOrder: number;
  status: string;
}): ChampPersonnaliseFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    libelle: ligne.label,
    type: ligne.type as ChampPersonnaliseFiche['type'],
    obligatoire: ligne.required,
    sensible: ligne.sensitive,
    modifiableParEmploye: ligne.employeeEditable,
    valeursPossibles: [...ligne.options],
    ordre: ligne.displayOrder,
    statut: ligne.status as ChampPersonnaliseFiche['statut'],
  };
}
