import { Injectable } from '@nestjs/common';
import {
  ALERTE_CERTIFICAT_JOURS,
  PERMISSIONS,
  REFUS_CONFIGURATION_SSO,
  SCOPES,
  type AvertissementSso,
  type CompteSecoursVue,
  type ConfigurationSsoInput,
  type ConfigurationSsoVue,
  type EffectiveRights,
  type MotifSecoursIneligible,
  type ParametresPlateformeSso,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { API_PREFIX } from '../../common/api.constants';
import { ApiException } from '../../common/errors/api-exception';
import { chiffrer } from '../../common/crypto/secret-box';
import { requireTenantId } from '../../common/tenant/tenant-context';
import { getEnv } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { EMPREINTE_INUTILISABLE } from '../../users/invitation.service';
import { lireCertificat } from './saml';

/**
 * Configuration de l'authentification unique d'une entreprise (`HRP-133`).
 *
 * **`CA-4` est un invariant, vérifié à chaque écriture et répété en base** :
 * une configuration active garde au moins un compte de secours **utilisable**
 * — actif, détenteur de `administration.sso.configurer` (sans quoi il
 * entrerait mais ne pourrait pas couper le SSO, ce que `CA-5` exige) et
 * pourvu d'un mot de passe. Le déclencheur différé ne sait dire que « au
 * moins un » ; le service dit lequel ne convient pas, et pourquoi
 * (`HRP-061`, un motif par correction).
 *
 * **Le secret du client n'est jamais rendu** : scellé à l'écriture, il n'est
 * relu que par la connexion. Une écriture sans secret conserve celui qui est
 * enregistré — c'est ce qui permet de corriger un domaine sans le ressaisir.
 */
@Injectable()
export class ConfigurationSsoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async lire(droits: EffectiveRights, maintenant: Date = new Date()): Promise<ConfigurationSsoVue> {
    const tenantId = requireTenantId();
    const plateforme = parametresPlateforme(tenantId);
    const modifiable = droits.has(PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER);
    const config = await this.prisma.db.ssoConfiguration.findUnique({
      where: { tenantId },
      include: { comptesSecours: { select: { userId: true } } },
    });
    if (!config) return { configuree: false, plateforme, modifiable };

    const secours = await this.evaluerSecours(config.comptesSecours.map((c) => c.userId));
    const certificat = config.certificate ? lireCertificat(config.certificate) : null;
    const bientotExpire =
      certificat !== null &&
      certificat.expireLe.getTime() - maintenant.getTime() < ALERTE_CERTIFICAT_JOURS * 86_400_000;

    const avertissements: AvertissementSso[] = [];
    if (config.enabled && !secours.some((c) => c.motif === null)) {
      avertissements.push('SECOURS_INUTILISABLE');
    }
    if (bientotExpire) avertissements.push('CERTIFICAT_BIENTOT_EXPIRE');

    return {
      configuree: true,
      plateforme,
      modifiable,
      protocole: config.protocol,
      emetteur: config.issuer,
      clientId: config.clientId,
      secretEnregistre: config.clientSecretSealed !== null,
      pointAutorisation: config.authorizationEndpoint,
      pointJeton: config.tokenEndpoint,
      pointCles: config.jwksUri,
      pointConnexion: config.ssoUrl,
      certificat: certificat
        ? {
            sujet: certificat.sujet,
            expireLe: certificat.expireLe.toISOString(),
            empreinte: certificat.empreinte,
            bientotExpire,
          }
        : null,
      attributEmail: config.emailAttribute,
      domaines: config.domains,
      approvisionnement: config.provisioning,
      active: config.enabled,
      activeLe: config.enabledAt?.toISOString() ?? null,
      comptesSecours: secours,
      avertissements,
    };
  }

  /**
   * Les comptes qui **peuvent** servir de secours — la liste que l'écran
   * propose. Ceux qui ne le peuvent pas n'y figurent pas : on ne propose pas
   * une case qui serait refusée (`HRP-082`).
   */
  async comptesSecoursEligibles(): Promise<CompteSecoursVue[]> {
    const tenantId = requireTenantId();
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.roleAssignment.findMany({
          where: {
            tenantId,
            scope: SCOPES.ENTREPRISE,
            role: {
              permissions: { some: { permissionCode: PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER } },
            },
          },
          select: { userId: true },
        }),
    );
    const evalues = await this.evaluerSecours([...new Set(lignes.map((l) => l.userId))]);
    return evalues.filter((c) => c.motif === null).sort((a, b) => a.email.localeCompare(b.email));
  }

  async enregistrer(
    entree: ConfigurationSsoInput,
    acteurId: string,
    droits: EffectiveRights,
    maintenant: Date = new Date(),
  ): Promise<ConfigurationSsoVue> {
    const tenantId = requireTenantId();
    exigerHttpsEnProduction(entree);

    if (
      entree.protocole === 'SAML' &&
      entree.certificat !== undefined &&
      lireCertificat(entree.certificat) === null
    ) {
      throw ApiException.validation([
        { field: 'certificat', rule: REFUS_CONFIGURATION_SSO.CERTIFICAT_INVALIDE },
      ]);
    }
    if (entree.active) await this.exigerSecours(entree.comptesSecours);

    await this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.ssoConfiguration.findUnique({
        where: { tenantId },
        include: { comptesSecours: { select: { userId: true } } },
      });

      let secretScelle: string | null = null;
      if (entree.protocole === 'OIDC') {
        if (entree.clientSecret !== undefined) secretScelle = chiffrer(entree.clientSecret);
        else if (avant?.protocol === 'OIDC' && avant.clientSecretSealed) {
          secretScelle = avant.clientSecretSealed;
        } else {
          throw ApiException.validation([
            { field: 'clientSecret', rule: REFUS_CONFIGURATION_SSO.SECRET_REQUIS },
          ]);
        }
      }

      let certificat: string | null = null;
      if (entree.protocole === 'SAML') {
        if (entree.certificat !== undefined) certificat = entree.certificat;
        else if (avant?.protocol === 'SAML' && avant.certificate) certificat = avant.certificate;
        else {
          throw ApiException.validation([
            { field: 'certificat', rule: REFUS_CONFIGURATION_SSO.CERTIFICAT_REQUIS },
          ]);
        }
      }

      const donnees = {
        protocol: entree.protocole,
        issuer: entree.emetteur,
        clientId: entree.protocole === 'OIDC' ? entree.clientId : null,
        clientSecretSealed: secretScelle,
        authorizationEndpoint: entree.protocole === 'OIDC' ? entree.pointAutorisation : null,
        tokenEndpoint: entree.protocole === 'OIDC' ? entree.pointJeton : null,
        jwksUri: entree.protocole === 'OIDC' ? entree.pointCles : null,
        ssoUrl: entree.protocole === 'SAML' ? entree.pointConnexion : null,
        certificate: certificat,
        emailAttribute: entree.protocole === 'SAML' ? entree.attributEmail : null,
        domains: [...entree.domaines],
        provisioning: entree.approvisionnement,
        enabled: entree.active,
        // La date d'activation est celle du **passage** à actif, pas de la
        // dernière retouche : on la garde tant que le SSO reste actif.
        enabledAt: entree.active ? (avant?.enabled ? avant.enabledAt : maintenant) : null,
      };

      const config = await tx.ssoConfiguration.upsert({
        where: { tenantId },
        create: { tenantId, ...donnees },
        update: donnees,
        select: { id: true },
      });

      // Le jeu de secours s'écrit en entier (`HRP-024`) ; le déclencheur
      // différé ne juge qu'à la fin de la transaction.
      await tx.ssoEmergencyAccount.deleteMany({ where: { configurationId: config.id } });
      if (entree.comptesSecours.length > 0) {
        await tx.ssoEmergencyAccount.createMany({
          data: [...new Set<string>(entree.comptesSecours)].map((userId) => ({
            tenantId,
            configurationId: config.id,
            userId,
          })),
        });
      }

      const apres = resumer({ ...donnees, comptesSecours: entree.comptesSecours });
      // Le scellé change à chaque écriture : on consigne le **geste** de
      // remplacement, jamais le secret ni son scellé.
      if (entree.protocole === 'OIDC' && entree.clientSecret !== undefined) {
        apres['secretRemplace'] = true;
      }
      const precedent = avant
        ? resumer({ ...avant, comptesSecours: avant.comptesSecours.map((c) => c.userId) })
        : null;
      if (JSON.stringify(precedent) !== JSON.stringify(apres)) {
        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.CONFIGURATION_SSO,
            resourceId: config.id,
            action:
              entree.active && !avant?.enabled
                ? AUDIT_ACTIONS.ACTIVER
                : !entree.active && avant?.enabled
                  ? AUDIT_ACTIONS.DESACTIVER_SSO
                  : avant
                    ? AUDIT_ACTIONS.MODIFIER
                    : AUDIT_ACTIONS.CREER,
            actorUserId: acteurId,
            before: precedent,
            after: apres,
          },
          tx,
        );
      }
    });

    return this.lire(droits, maintenant);
  }

  /**
   * Activer ou couper d'un geste (`CA-5`) — le jour d'une panne, l'administrateur
   * de secours n'a pas à ressaisir la configuration pour fermer la porte.
   */
  async basculer(
    active: boolean,
    acteurId: string,
    droits: EffectiveRights,
    maintenant: Date = new Date(),
  ): Promise<ConfigurationSsoVue> {
    const tenantId = requireTenantId();
    const config = await this.prisma.db.ssoConfiguration.findUnique({
      where: { tenantId },
      include: { comptesSecours: { select: { userId: true } } },
    });
    if (!config) {
      throw ApiException.conflict('SSO is not configured', [
        { field: 'active', rule: REFUS_CONFIGURATION_SSO.NON_CONFIGURE },
      ]);
    }
    if (config.enabled === active) return this.lire(droits, maintenant);
    if (active) await this.exigerSecours(config.comptesSecours.map((c) => c.userId));

    await this.prisma.db.$transaction(async (tx) => {
      await tx.ssoConfiguration.update({
        where: { tenantId },
        data: { enabled: active, enabledAt: active ? maintenant : null },
      });
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.CONFIGURATION_SSO,
          resourceId: config.id,
          action: active ? AUDIT_ACTIONS.ACTIVER : AUDIT_ACTIONS.DESACTIVER_SSO,
          actorUserId: acteurId,
          before: { active: config.enabled },
          after: { active },
        },
        tx,
      );
    });
    return this.lire(droits, maintenant);
  }

  /** `CA-4` — au moins un secours, et chacun utilisable. */
  private async exigerSecours(userIds: readonly string[]): Promise<void> {
    if (userIds.length === 0) {
      throw ApiException.validation([
        { field: 'comptesSecours', rule: REFUS_CONFIGURATION_SSO.SECOURS_REQUIS },
      ]);
    }
    const evalues = await this.evaluerSecours(userIds);
    const refus = evalues.filter((c) => c.motif !== null);
    if (refus.length > 0 || evalues.length !== new Set(userIds).size) {
      throw ApiException.validation(
        refus.length > 0
          ? refus.map((c) => ({
              field: 'comptesSecours',
              rule: REFUS_CONFIGURATION_SSO.SECOURS_INELIGIBLE,
              params: { userId: c.userId, motif: c.motif ?? '' },
            }))
          : [{ field: 'comptesSecours', rule: REFUS_CONFIGURATION_SSO.SECOURS_INELIGIBLE }],
      );
    }
  }

  /**
   * Juge chaque compte **dans l'entreprise courante** : un identifiant d'une
   * autre entreprise n'est pas trouvé, et sort donc de la liste — ce que
   * `exigerSecours` refuse en comparant les tailles.
   */
  private async evaluerSecours(userIds: readonly string[]): Promise<CompteSecoursVue[]> {
    if (userIds.length === 0) return [];
    const comptes = await this.prisma.db.user.findMany({
      where: { id: { in: [...userIds] } },
      select: {
        id: true,
        email: true,
        status: true,
        passwordHash: true,
        roleAssignments: {
          select: { role: { select: { permissions: { select: { permissionCode: true } } } } },
        },
      },
    });
    return comptes.map((c) => {
      const droit = c.roleAssignments.some((a) =>
        a.role.permissions.some(
          (p) => p.permissionCode === PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER,
        ),
      );
      const motif: MotifSecoursIneligible | null =
        c.status !== 'ACTIVE'
          ? 'INACTIF'
          : !droit
            ? 'SANS_DROIT'
            : c.passwordHash === EMPREINTE_INUTILISABLE
              ? 'SANS_MOT_DE_PASSE'
              : null;
      return { userId: c.id, email: c.email, motif };
    });
  }
}

/**
 * Les adresses à déclarer chez le fournisseur. L'identifiant d'entité est
 * **propre à l'entreprise** : deux entreprises sur un même fournisseur
 * déclarent deux applications distinctes, et une assertion émise pour l'une
 * ne porte pas l'audience de l'autre (`CA-7`, en défense en profondeur de la
 * tentative qui porte déjà son tenant).
 */
export function parametresPlateforme(tenantId: string): ParametresPlateformeSso {
  const base = `${getEnv().API_URL.replace(/\/+$/, '')}/${API_PREFIX}/auth/sso`;
  return {
    redirectUri: `${base}/oidc/retour`,
    acsUrl: `${base}/saml/acs`,
    entityId: `${base}/saml/entreprise/${tenantId}`,
  };
}

/**
 * Hors développement, un point d'accès en clair est refusé même sur
 * `localhost` : le fournisseur de test joint sur le poste n'a pas de sens en
 * production, et l'y admettre ferait de la configuration un moyen de faire
 * appeler par le serveur ses propres services internes.
 */
function exigerHttpsEnProduction(entree: ConfigurationSsoInput): void {
  if (getEnv().NODE_ENV !== 'production') return;
  const adresses =
    entree.protocole === 'OIDC'
      ? {
          emetteur: entree.emetteur,
          pointAutorisation: entree.pointAutorisation,
          pointJeton: entree.pointJeton,
          pointCles: entree.pointCles,
        }
      : { pointConnexion: entree.pointConnexion };
  const fautives = Object.entries(adresses).filter(([, url]) => !url.startsWith('https://'));
  if (fautives.length > 0) {
    throw ApiException.validation(fautives.map(([field]) => ({ field, rule: 'url-fournisseur' })));
  }
}

/** Ce que l'audit consigne : jamais le secret, l'empreinte du certificat seulement. */
function resumer(c: {
  protocol: string;
  issuer: string;
  clientId: string | null;
  clientSecretSealed: string | null;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  jwksUri: string | null;
  ssoUrl: string | null;
  certificate: string | null;
  emailAttribute: string | null;
  domains: readonly string[];
  provisioning: boolean;
  enabled: boolean;
  comptesSecours: readonly string[];
}): Record<string, string | boolean | string[] | null> {
  return {
    protocole: c.protocol,
    emetteur: c.issuer,
    clientId: c.clientId,
    // Le scellé change à chaque écriture (vecteur aléatoire) : seule sa
    // présence est consignée.
    secretEnregistre: c.clientSecretSealed !== null,
    pointAutorisation: c.authorizationEndpoint,
    pointJeton: c.tokenEndpoint,
    pointCles: c.jwksUri,
    pointConnexion: c.ssoUrl,
    certificat: c.certificate ? (lireCertificat(c.certificate)?.empreinte ?? null) : null,
    attributEmail: c.emailAttribute,
    domaines: [...c.domains].sort(),
    approvisionnement: c.provisioning,
    active: c.enabled,
    comptesSecours: [...new Set(c.comptesSecours)].sort(),
  };
}
