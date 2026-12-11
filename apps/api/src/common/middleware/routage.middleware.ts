import { Injectable, type NestMiddleware } from '@nestjs/common';
import { TENANT_SLUG_PATTERN } from '@hrp/shared';
import type { NextFunction, Request, Response } from 'express';
import { COOKIE_ENTREPRISE, ENTREPRISE_NOMMEE, parseCookies } from '../../auth/session-cookie';
import { slugDepuisHote } from '../../auth/tenant-resolver.service';
import { getEnv } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { dansLaBase } from '../../prisma/routage/contexte-base';

/** La connexion nomme l'entreprise dans son corps, ou ne la nomme pas : opérateur. */
const CHEMIN_CONNEXION = '/auth/login';

interface EntrepriseNommee {
  slug: string | undefined;
  /** La requête nomme l'entreprise elle-même : l'indication est à reposer. */
  explicite: boolean;
}

/**
 * Entreprise nommée par la requête : sous-domaine, puis champ `entreprise`
 * du corps ou de la requête, puis cookie d'indication.
 *
 * Même ordre que la résolution de la connexion (`HRP-013`) — le sous-domaine
 * l'emporte. La connexion **ignore le cookie** : un corps sans entreprise y
 * est un compte opérateur (`HRP-019`), et une indication laissée par une
 * session précédente l'enverrait chercher son compte dans la base d'un client.
 */
function entrepriseNommee(request: Request): EntrepriseNommee {
  const hote = slugDepuisHote(request.headers.host, getEnv().DOMAINE_PLATEFORME);
  if (hote) return { slug: hote, explicite: false };

  const corps = (request.body as Record<string, unknown> | undefined)?.['entreprise'];
  const requete = request.query['entreprise'];
  const champ =
    typeof corps === 'string' ? corps : typeof requete === 'string' ? requete : undefined;
  if (champ?.trim()) return { slug: champ.trim().toLowerCase(), explicite: true };

  if (request.path.endsWith(CHEMIN_CONNEXION)) return { slug: undefined, explicite: true };

  return { slug: parseCookies(request.headers.cookie)[COOKIE_ENTREPRISE.name], explicite: false };
}

/**
 * Épingle la requête sur la base de l'entreprise qu'elle nomme (`HRP-136`,
 * `CA-1`).
 *
 * Posé **avant** la session : c'est dans la base de l'entreprise que vit la
 * session, et la chercher ailleurs rendrait 401 à tout client dédié. Une
 * entreprise partagée ou inconnue n'épingle rien — la base partagée répond,
 * et une entreprise inconnue y échoue exactement comme avant. Une bascule en
 * cours refuse **ici**, en 503 : la connexion même dit la maintenance.
 */
@Injectable()
export class RoutageBaseMiddleware implements NestMiddleware {
  constructor(private readonly prisma: PrismaService) {}

  async use(request: Request, response: Response, next: NextFunction): Promise<void> {
    await this.prisma.bases.assurerFrais();

    const nommee = entrepriseNommee(request);
    const slug = nommee.slug && TENANT_SLUG_PATTERN.test(nommee.slug) ? nommee.slug : undefined;

    // L'indication n'est **posée qu'avec une session** (`setSessionCookie`) :
    // une connexion refusée ne laisse rien derrière elle. On ne fait ici que
    // dire ce que la requête a nommé — `null` pour une connexion d'opérateur,
    // qui efface une indication laissée par une session précédente.
    if (nommee.explicite) response.locals[ENTREPRISE_NOMMEE] = slug ?? null;

    const base = slug ? this.prisma.bases.baseDuSlug(slug) : undefined;
    if (!base) {
      next();
      return;
    }

    dansLaBase({ cle: base.cle, origine: 'requête' }, () => next());
  }
}
