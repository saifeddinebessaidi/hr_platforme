import { Injectable } from '@nestjs/common';
import { TENANT_SLUG_PATTERN } from '@hrp/shared';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { getEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Résolution de l'entreprise **avant** l'authentification (HRP-013).
 *
 * La même adresse électronique peut exister dans deux entreprises — c'est une
 * décision assumée de `HRP-012` (un consultant sert deux clients). La
 * connexion doit donc savoir quelle entreprise est visée avant de vérifier
 * quoi que ce soit.
 *
 * Deux sources, dans cet ordre :
 *  1. le **sous-domaine** de la requête (`medina-textile.rh.exemple.tn`) ;
 *  2. le champ `entreprise` du corps, utilisé en développement local où tout
 *     tient sur `localhost`.
 *
 * Le sous-domaine l'emporte : sur une adresse de tenant, le corps ne doit pas
 * pouvoir déplacer la connexion ailleurs.
 */

/**
 * Entreprise visée par une tentative de connexion.
 *
 * `operateur` : aucun slug fourni — compte opérateur plateforme, hors tenant.
 * `suspendue` : entreprise existante mais suspendue (`HRP-021`). Seule la
 *               connexion la distingue, et volontairement : `CA-1` veut que
 *               l'utilisateur comprenne pourquoi il n'entre plus. La
 *               divulgation est bornée — le slug est déjà public, il est dans
 *               l'adresse — et ne porte sur aucun compte. Partout ailleurs,
 *               elle est traitée comme inconnue.
 * `inconnue`  : slug fourni mais sans entreprise correspondante, ou
 *               entreprise archivée. Ce n'est **pas** une erreur distincte
 *               pour l'appelant : le contrôleur poursuit avec un identifiant
 *               impossible, pour que l'échec coûte le même temps et renvoie le
 *               même message qu'un mot de passe faux (CA-2).
 */
export type TenantCible =
  | { kind: 'entreprise'; tenantId: string; slug: string }
  | { kind: 'operateur' }
  | { kind: 'suspendue'; slug: string }
  | { kind: 'inconnue'; slug: string };

/**
 * Identifiant qui n'appartiendra jamais à une entreprise : il sert à faire
 * parcourir à une entreprise inconnue exactement le même chemin qu'à un mot de
 * passe faux, vérification Argon2 du leurre comprise.
 */
export const TENANT_INTROUVABLE = '00000000-0000-4000-8000-000000000000';

@Injectable()
export class TenantResolverService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Résout l'entreprise depuis l'hôte de la requête, à défaut depuis le slug
   * fourni par le formulaire.
   */
  async resolve(input: {
    host?: string | undefined;
    slug?: string | undefined;
  }): Promise<TenantCible> {
    const slug = slugDepuisHote(input.host, getEnv().DOMAINE_PLATEFORME) ?? input.slug;
    if (!slug) return { kind: 'operateur' };

    // Le slug n'est pas encore validé lorsqu'il vient de l'hôte : un
    // sous-domaine est une entrée non maîtrisée comme une autre.
    if (!TENANT_SLUG_PATTERN.test(slug)) return { kind: 'inconnue', slug };

    // Exemption déclarée : la portée tenant ne peut pas être ouverte avant que
    // le tenant soit connu — c'est précisément ce qu'on cherche (HRP-011, CA-4).
    const tenant = await runWithoutTenant('résolution de l’entreprise à la connexion', () =>
      this.prisma.db.tenant.findUnique({
        where: { slug },
        select: { id: true, status: true },
      }),
    );

    // Une entreprise suspendue ne laisse plus personne entrer, mais le dit
    // (`HRP-021`, CA-1) : son contrat est vivant, et renvoyer ses utilisateurs
    // vers un « identifiants incorrects » les enverrait réinitialiser des mots
    // de passe parfaitement valides.
    //
    // Une entreprise archivée, elle, reste indiscernable d'une entreprise
    // inexistante : le contrat est clos, il n'y a plus personne à renseigner.
    if (!tenant) return { kind: 'inconnue', slug };
    if (tenant.status === 'SUSPENDED') return { kind: 'suspendue', slug };
    if (tenant.status !== 'ACTIVE') return { kind: 'inconnue', slug };

    return { kind: 'entreprise', tenantId: tenant.id, slug };
  }

  /** Identifiant à passer à l'authentification pour une cible donnée. */
  static tenantIdPour(cible: TenantCible): string | null {
    switch (cible.kind) {
      case 'entreprise':
        return cible.tenantId;
      case 'operateur':
        return null;
      // Une entreprise suspendue n'authentifie personne : hors de la
      // connexion — qui, elle, le dit —, elle emprunte le chemin de l'échec
      // comme une entreprise inconnue.
      case 'suspendue':
      case 'inconnue':
        return TENANT_INTROUVABLE;
    }
  }

  /** Slug de la cible, pour les compteurs de débit et les journaux. */
  static slugPour(cible: TenantCible): string | null {
    return cible.kind === 'operateur' ? null : cible.slug;
  }
}

/**
 * Extrait le slug d'un en-tête `Host`.
 *
 * Un hôte à deux étiquettes ou moins (`localhost`, `exemple.tn`) n'a pas de
 * sous-domaine exploitable ; `www` et `api` sont des sous-domaines techniques,
 * jamais des entreprises.
 */
const SOUS_DOMAINES_RESERVES = new Set(['www', 'api', 'app', 'admin']);

/** Adresse IPv4 littérale : `127.0.0.1` n'a pas de sous-domaine, il a quatre octets. */

export function slugDepuisHote(
  host: string | undefined,
  domaine: string | undefined,
): string | undefined {
  // Sans domaine déclaré, l'hôte ne désigne aucune entreprise : celui de
  // l'hébergeur (`hrpapi-production.up.railway.app`) n'est pas un sous-domaine
  // d'entreprise, et le prendre pour tel refusait toute connexion.
  if (!host || !domaine) return undefined;

  // Une adresse IPv6 arrive entre crochets (`[::1]:4000`) : aucun slug à y lire.
  if (host.includes('[')) return undefined;

  // L'en-tête porte le port.
  const nom = host.split(':')[0]?.trim().toLowerCase();
  if (!nom) return undefined;

  // Exactement une étiquette devant le domaine : `a.b.<domaine>` n'est pas une
  // entreprise, et une adresse IP ne se termine jamais par un nom de domaine.
  const suffixe = `.${domaine.toLowerCase()}`;
  if (!nom.endsWith(suffixe)) return undefined;
  const premiere = nom.slice(0, -suffixe.length);
  if (!premiere || premiere.includes('.') || SOUS_DOMAINES_RESERVES.has(premiere)) {
    return undefined;
  }

  return premiere;
}
