import { Injectable } from '@nestjs/common';
import {
  AVERTISSEMENT_IDENTIFIANT_LEGAL,
  ERROR_CODES,
  ROLES_ADMINISTRATEUR_PRINCIPAL,
  SCOPES,
  type CreerEntrepriseInput,
  type EntrepriseCreee,
  TENANT_SLUG_MAX_LENGTH,
  slugDepuisNom,
} from '@hrp/shared';
import { normalise } from '../auth/auth.service';
import { RolesService } from '../authz/roles.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { InvitationService, type ClientInvitation } from '../users/invitation.service';

const logger = createLogger('console');

/**
 * Création d'une entreprise cliente et de son premier Propriétaire (HRP-020).
 *
 * **Tout ou rien.** Entreprise, huit rôles système, compte Propriétaire au
 * statut `invité`, invitation et courriel en file tiennent dans une seule
 * transaction (`CA-2`). Une entreprise sans rôles, un propriétaire sans
 * invitation, une invitation vers une entreprise qui n'existe pas : trois
 * états qu'aucun rattrapage ne corrige proprement, et qu'un client découvre
 * toujours avant l'éditeur.
 *
 * **L'opérateur ne choisit aucun mot de passe** et n'accède jamais au compte
 * qu'il ouvre. Ce n'est pas une précaution d'ergonomie : un mot de passe
 * choisi par l'éditeur est un accès de l'éditeur au compte de son client.
 */
@Injectable()
export class CreationEntrepriseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: RolesService,
    private readonly invitations: InvitationService,
    private readonly audit: AuditService,
  ) {}

  async creer(
    saisie: CreerEntrepriseInput,
    operateurId: string | null,
    rolesOperateur: readonly string[] = [],
  ): Promise<EntrepriseCreee> {
    const email = normalise(saisie.emailProprietaire);

    await this.verifierIdentifiantLegal(saisie);
    const slug = saisie.slug ?? (await this.slugLibre(saisie.nom));

    const creation = await this.prisma.db.$transaction(async (tx) => {
      // `Tenant` est la racine de l'isolation : elle n'a pas de `tenant_id`,
      // et la créer ne demande donc aucune portée ouverte (`HRP-010`).
      const entreprise = await tx.tenant.create({
        data: {
          name: saisie.nom,
          slug,
          legalId: saisie.identifiantLegal,
          country: saisie.pays,
          defaultTimeZone: saisie.fuseau,
          currency: saisie.devise,
        },
        select: { id: true, name: true, slug: true },
      });

      // À partir d'ici, tout se passe **dans la portée de l'entreprise qui
      // vient de naître**. L'opérateur n'a pas de portée tenant (`HRP-022`) ;
      // sans cette ouverture explicite, l'extension d'isolation refuserait
      // chaque écriture — ce qui est le bon défaut, et la raison pour laquelle
      // l'exception est ici, visible, plutôt que diluée dans les services.
      return runWithTenant(
        entreprise.id,
        async () => {
          await this.roles.provisionSystemRoles(tx);

          const { envoyees, refusees } = await this.invitations.inviter(
            [
              {
                email,
                roles: ROLES_ADMINISTRATEUR_PRINCIPAL.map((code) => ({
                  code,
                  scope: SCOPES.ENTREPRISE,
                })),
              },
            ],
            operateurId,
            new Date(),
            tx as ClientInvitation,
          );

          const invitation = envoyees[0];
          if (!invitation) {
            // Refus nommé par `HRP-023` : adresse déjà prise, rôle inconnu…
            // Sur une entreprise qui vient de naître, aucun n'est censé
            // survenir — d'où l'erreur franche plutôt qu'un rapport partiel.
            throw ApiException.conflict(
              `Owner invitation refused: ${refusees[0]?.raison ?? 'unknown'}`,
            );
          }

          const proprietaire = await tx.user.findFirstOrThrow({
            where: { email },
            select: { id: true, email: true },
          });

          await this.audit.consigner(
            {
              resourceType: AUDIT_RESOURCES.ENTREPRISE,
              resourceId: entreprise.id,
              action: AUDIT_ACTIONS.CREER,
              actorUserId: operateurId,
              actorRoles: rolesOperateur,
              after: {
                nom: entreprise.name,
                slug: entreprise.slug,
                pays: saisie.pays,
                proprietaire: proprietaire.id,
              },
              reason: 'création depuis la console opérateur',
            },
            tx,
          );

          return {
            id: entreprise.id,
            nom: entreprise.name,
            slug: entreprise.slug,
            proprietaire: { id: proprietaire.id, email: proprietaire.email },
            invitation: { id: invitation.id, expiresAt: invitation.expiresAt },
          } satisfies EntrepriseCreee;
        },
        // L'acteur reste l'opérateur : c'est lui qui agit, dans la portée
        // d'une entreprise à laquelle il n'appartient pas.
        { ...(operateurId ? { userId: operateurId } : {}), roles: rolesOperateur },
      );
    });

    logger.info('Entreprise créée depuis la console', {
      tenantId: creation.id,
      operateurId,
    });

    return creation;
  }

  /**
   * Identifiant d'URL tiré du nom quand l'opérateur n'en a pas saisi : le
   * premier libre parmi `medina-textile`, `medina-textile-2`, `-3`…
   *
   * Lu **hors transaction** : deux créations simultanées du même nom peuvent
   * viser le même identifiant, et l'unicité en base refuse alors la seconde
   * (409) plutôt que d'en créer deux. Un nom sans lettre ni chiffre latins
   * n'a pas d'identifiant à proposer : refus nommé sur `slug`, à saisir.
   */
  private async slugLibre(nom: string): Promise<string> {
    const base = slugDepuisNom(nom);
    if (!base) {
      throw ApiException.validation([{ field: 'slug', rule: 'slug-a-saisir' }]);
    }

    const pris = new Set(
      (
        await runWithoutTenant('console opérateur : identifiants d’URL déjà pris (HRP-020)', () =>
          this.prisma.db.tenant.findMany({
            where: { OR: [{ slug: base }, { slug: { startsWith: `${base}-` } }] },
            select: { slug: true },
          }),
        )
      ).map((ligne) => ligne.slug),
    );

    for (let rang = 1; ; rang += 1) {
      const suffixe = rang === 1 ? '' : `-${rang}`;
      const candidat = `${base.slice(0, TENANT_SLUG_MAX_LENGTH - suffixe.length).replace(/-+$/, '')}${suffixe}`;
      if (!pris.has(candidat)) return candidat;
    }
  }

  /**
   * Identifiant légal (`CA-5`).
   *
   * Deux cas, et deux réponses différentes :
   *
   *  • **même pays, même identifiant** — impossible, la base porte la
   *    contrainte `(pays, identifiant_legal)`. Refus sec, sans confirmation
   *    possible : ce serait la même entreprise ;
   *  • **autre pays, même identifiant** — légitime, un numéro national n'a
   *    aucune raison d'être unique au monde. Mais assez rare pour mériter un
   *    second regard : la création n'aboutit qu'avec une confirmation.
   */
  private async verifierIdentifiantLegal(saisie: CreerEntrepriseInput): Promise<void> {
    const homonymes = await runWithoutTenant(
      'console opérateur : contrôle d’unicité d’un identifiant légal (HRP-020)',
      () =>
        this.prisma.db.tenant.findMany({
          where: { legalId: saisie.identifiantLegal, status: 'ACTIVE' },
          select: { id: true, country: true },
        }),
    );

    if (homonymes.length === 0) return;

    if (homonymes.some((entreprise) => entreprise.country === saisie.pays)) {
      throw ApiException.conflict(`Legal id already used in ${saisie.pays}`, [
        { field: 'identifiantLegal', rule: 'deja-utilise-dans-ce-pays' },
      ]);
    }

    if (!saisie.confirmerIdentifiantLegalExistant) {
      throw new ApiException(
        ERROR_CODES.CONFLICT,
        'Legal id already used by an active company in another country',
        [
          {
            field: 'identifiantLegal',
            rule: AVERTISSEMENT_IDENTIFIANT_LEGAL,
            params: { pays: homonymes.map((entreprise) => entreprise.country).join(', ') },
          },
        ],
      );
    }
  }
}
