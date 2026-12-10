import type { INestApplication } from '@nestjs/common';
import type { Response, Test } from 'supertest';
import request from 'supertest';
import { API_PREFIX } from '../src/common/api.constants';

/**
 * Une modification de fiche **approuvée dans la foulée** par un second compte.
 *
 * Depuis les quatre yeux, `PATCH /employes/:id` ne fait que **demander** un
 * changement de poste, de département, de site, de grade ou de manager. Les
 * suites écrites avant éprouvent ce qui se passe **une fois le changement
 * appliqué** — historique, effet différé, réaffectation des évaluations — et
 * l'application passe désormais par l'approbation : ce helper la fait, par
 * l'API et avec un autre compte, plutôt que de contourner la règle.
 *
 * Il reste « attendable » comme la requête d'origine : un refus à la demande
 * (boucle, rattachement archivé) se lit comme avant.
 */
export function avecApprobation(
  app: INestApplication,
  requete: Test,
  cookieApprobateur: () => string,
): PromiseLike<Response> & { expect(statut: number): Promise<Response> } {
  const approuver = async (reponse: Response): Promise<Response> => {
    const id = (reponse.body as { changement?: { id?: string } | null }).changement?.id;
    if (id === undefined) return reponse;
    await request(app.getHttpServer())
      .post(`/${API_PREFIX}/employes/changements/${id}/approuver`)
      .set('Cookie', cookieApprobateur())
      .expect(201);
    return reponse;
  };

  return {
    then: (succes, echec) => requete.then(succes, echec),
    expect: async (statut: number) => approuver(await requete.expect(statut)),
  };
}
