import {
  Injectable,
  SetMetadata,
  type CanActivate,
  type CustomDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES, champsRefusesPourEmploye } from '@hrp/shared';
import type { Request } from 'express';
import { ApiException } from '../common/errors/api-exception';
import { ChampsService } from './champs.service';

/**
 * Liste blanche des champs modifiables par l'employé, **appliquée côté
 * serveur** (HRP-035, `RG-EMP-04`, `TST-002`).
 *
 * Le point de sécurité déterminant du ticket tient en une phrase : *désactiver
 * un champ dans le formulaire ne protège rien*. `TST-002` consiste exactement
 * à contourner ce formulaire — une requête directe modifiant le poste — et la
 * seule réponse qui compte est celle du serveur.
 *
 * **Une garde plutôt qu'un intercepteur de réponse.** La question posée n'est
 * pas « que renvoyer ? » mais « cette requête a-t-elle le droit d'exister ? ».
 * Une garde tranche avant la validation du corps, ce qui donne au refus son
 * code juste : **403** — ce champ ne vous appartient pas — et non 422, qui
 * dirait que la valeur était mal formée et laisserait croire qu'une autre
 * passerait.
 *
 * **Elle ne s'applique qu'aux routes marquées.** `@ModificationParEmploye()`
 * est posé par les endpoints où l'employé écrit sur son propre dossier
 * (`HRP-070`) ; une route RH porte ses propres permissions et n'a rien à
 * faire ici — un responsable RH *doit* pouvoir changer un poste.
 *
 * La liste noire absolue est appliquée par `champsRefusesPourEmploye`, qui la
 * vérifie **avant** de consulter le périmètre : la configuration ne peut donc
 * pas l'ouvrir (`CA-3`), y compris si une ligne erronée dormait en base.
 */

export const MODIFICATION_EMPLOYE_METADATA = 'hrp:modification-employe';

/**
 * Marque un endpoint par lequel un employé écrit sur son propre dossier.
 *
 * Posé **en plus** du marqueur d'accès (`@RequierePermission('moi.dossier.modifier')`),
 * qu'il ne remplace pas : l'un dit qui entre, l'autre dit ce qu'il peut
 * écrire une fois entré.
 */
export function ModificationParEmploye(): CustomDecorator<string> {
  return SetMetadata(MODIFICATION_EMPLOYE_METADATA, true);
}

@Injectable()
export class ChampsEmployeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly champs: ChampsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const marquee = this.reflector.getAllAndOverride<boolean>(MODIFICATION_EMPLOYE_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (marquee !== true) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const cles = clesDuCorps(request.body);
    if (cles.length === 0) return true;

    const refuses = champsRefusesPourEmploye(cles, await this.champs.perimetreEmploye());
    if (refuses.length === 0) return true;

    // `CA-2` — la tentative part au journal avant que la requête soit
    // refusée. Consignée hors transaction, puisqu'il n'y en a pas : rien n'a
    // été écrit, et c'est précisément ce que le journal retient.
    await this.champs.consignerRefus(`${request.method} ${request.path}`, refuses);

    throw new ApiException(
      ERROR_CODES.FORBIDDEN,
      `fields not editable by the employee: ${refuses.map((refus) => refus.champ).join(', ')}`,
      refuses.map((refus) => ({ field: refus.champ, rule: refus.motif })),
    );
  }
}

/**
 * Clés écrites par la requête.
 *
 * Les valeurs de champs personnalisés arrivent sous `champsPersonnalises`,
 * un objet : ses **clés** sont des noms de champs au même titre que les
 * autres, et les laisser de côté rouvrirait par la cave ce que la porte
 * refuse.
 */
function clesDuCorps(corps: unknown): string[] {
  if (typeof corps !== 'object' || corps === null || Array.isArray(corps)) return [];

  const cles: string[] = [];
  for (const [cle, valeur] of Object.entries(corps as Record<string, unknown>)) {
    if (cle === 'champsPersonnalises') {
      if (typeof valeur === 'object' && valeur !== null && !Array.isArray(valeur)) {
        cles.push(...Object.keys(valeur as Record<string, unknown>));
      }
      continue;
    }
    cles.push(cle);
  }
  return cles;
}
