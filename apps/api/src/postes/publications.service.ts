import {
  GESTE_PUBLICATION_PAR_STATUT,
  REFUS_PUBLICATION,
  lienOffreValide,
  motifACloturer,
  type CloturerPublicationInput,
  type EnregistrerPublicationInput,
  type ProlongerPublicationInput,
  type PublicationExterne,
  type StatutDemandePoste,
  type StatutPublication,
  type SuiviPublications,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import type { ActeurAutorise } from '../authz/scope.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { PostesService } from './postes.service';

/**
 * Suivi de publication externe (HRP-114, `POS-EXT-001`, `EXI-POS-06`,
 * `RG-POS-03`).
 *
 * Six décisions portent ce service.
 *
 * **Publier est le geste `ouvrir_externe`, pas une écriture à côté.** Le
 * poste passe à « publié » et l'offre s'écrit **dans la même transaction**
 * (`avancerDans`, extrait pour cela) : un poste publié sans offre est ce que
 * `RG-POS-03` interdit, et deux transactions l'auraient rendu possible à la
 * première panne. `CA-6` (`RG-POS-01`) et la fenêtre interne de `HRP-113`
 * n'ont alors **pas une ligne à elles** — ce sont les contrôles que ce geste
 * porte déjà.
 *
 * **L'ordre d'écriture n'est pas indifférent** (`HRP-086`, même soin) : le
 * statut du poste bouge **avant** l'insertion de l'offre, parce que le
 * déclencheur de la base refuse une offre attachée à un poste qui n'est pas
 * `OUVERTE_EXTERNE`. La règle est ainsi posée deux fois, et la base est la
 * seule des deux qu'aucun chemin ne contourne.
 *
 * **Une seconde plateforme n'est pas une seconde ouverture** (`CA-3`) : la
 * table `GESTE_PUBLICATION_PAR_STATUT` dit lequel des deux cas on regarde,
 * totale et indexée par le statut (`HRP-080`, `HRP-088`).
 *
 * **Rien ne se clôt tout seul** (`CA-4`, `RG-POS-03`) : il n'existe aucune
 * tâche de fond ici, et aucune clôture de poste ne ferme ses offres. Une
 * échéance atteinte **signale** (`motifACloturer`, dérivé, jamais stocké) ;
 * fermer d'office aurait affirmé un fait que personne n'a constaté.
 *
 * **Le lien est vérifié trois fois** (`CA-1`, `CA-2`, `TST-020`) — schéma,
 * service, `CHECK` — et c'est la **même fonction pure** aux trois endroits :
 * `TST-020` passe par l'API, et un contrôle qui ne vivrait qu'au formulaire
 * se contourne avec `curl` (`HRP-035`, `HRP-106`, `HRP-109`).
 *
 * **Aucune donnée de candidat n'entre ici** (`CA-8`, `RG-POS-04`) : ce n'est
 * pas un filtre, c'est l'absence de colonne et l'absence de champ dans le
 * contrat (`HRP-072`, `HRP-090`, `HRP-099`, même technique).
 */
@Injectable()
export class PublicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly postes: PostesService,
  ) {}

  /** L'écran `POS-EXT-001` en un appel. */
  async suivi(
    demandeId: string,
    acteur: ActeurAutorise,
    maintenant = new Date(),
  ): Promise<SuiviPublications> {
    const poste = await this.postes.pourPublication(demandeId, acteur);
    const aujourdhui = jourIso(maintenant);

    const lignes = await this.prisma.db.externalPosting.findMany({
      where: { jobRequestId: demandeId },
      orderBy: [{ publishedOn: 'desc' }, { id: 'asc' }],
      select: SELECTION_PUBLICATION,
    });

    return {
      demandeId: poste.id,
      intitule: poste.title,
      statutPoste: poste.status,
      publication: GESTE_PUBLICATION_PAR_STATUT[poste.status],
      publications: lignes.map((ligne) => vueDe(ligne, poste.status, aujourdhui)),
      aujourdhui,
    };
  }

  /**
   * Enregistrer une publication (`CA-1`, `CA-3`, `CA-6`, `CA-7`, `TST-020`).
   *
   * **409 et non 422 pour un poste non publiable** (`HRP-061`, même
   * arbitrage) : la saisie est bien formée, c'est l'état du poste qui s'y
   * oppose — un 422 ferait relire le formulaire là où il faut regarder le
   * circuit de validation. Le **lien**, lui, est bien une faute de saisie :
   * 422, et le refus nomme le champ.
   */
  async publier(
    demandeId: string,
    input: EnregistrerPublicationInput,
    acteur: ActeurAutorise,
    maintenant = new Date(),
  ): Promise<PublicationExterne> {
    const poste = await this.postes.pourPublication(demandeId, acteur);
    const aujourdhui = jourIso(maintenant);

    /*
     * Le lien, rejoué au point d'écriture : le schéma l'a déjà vu, mais le
     * service n'est pas appelé que par le contrôleur (`HRP-036`, même
     * engagement), et c'est `TST-020` qu'on tient ici.
     */
    if (input.plateforme.trim() === '' || input.lienOffre.trim() === '') {
      throw ApiException.validation([{ field: 'lienOffre', rule: REFUS_PUBLICATION.LIEN_REQUIS }]);
    }
    if (!lienOffreValide(input.lienOffre)) {
      throw ApiException.validation([
        { field: 'lienOffre', rule: REFUS_PUBLICATION.LIEN_INVALIDE },
      ]);
    }

    const geste = GESTE_PUBLICATION_PAR_STATUT[poste.status];
    if (geste === 'REFUSEE') {
      throw ApiException.conflict(REFUS_PUBLICATION.POSTE_NON_PUBLIABLE, [
        {
          field: 'statut',
          rule: REFUS_PUBLICATION.POSTE_NON_PUBLIABLE,
          params: { statut: poste.status },
        },
      ]);
    }

    const publieeLe = input.publieeLe ?? aujourdhui;
    const clotureLePrevue = input.clotureLePrevue ?? null;

    const ligne = await this.prisma.db.$transaction(async (tx) => {
      /*
       * `CA-6`, `CA-7` — le geste porte ses propres refus : `RG-POS-01` par
       * la table des transitions, la fenêtre interne par la politique figée
       * (`HRP-113`). On ne les rejoue pas ici : une règle rejouée est la
       * première lue et la seconde à décider (`HRP-070`).
       */
      if (geste === 'OUVRE') {
        await this.postes.avancerDans(
          tx,
          demandeId,
          'ouvrir_externe',
          input.justification ?? null,
          acteur,
        );
      }

      const creee = await tx.externalPosting.create({
        data: {
          tenantId: requireTenantId(),
          jobRequestId: demandeId,
          platform: input.plateforme.trim(),
          offerUrl: input.lienOffre.trim(),
          publishedOn: new Date(`${publieeLe}T00:00:00.000Z`),
          ...(clotureLePrevue === null
            ? {}
            : { plannedCloseOn: new Date(`${clotureLePrevue}T00:00:00.000Z`) }),
          recordedByUserId: acteur.userId,
        },
        select: SELECTION_PUBLICATION,
      });

      // Dans la transaction (`HRP-026`) : une publication annulée ne doit pas
      // laisser la trace d'une offre qui n'a jamais été en ligne.
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.PUBLIER,
          resourceType: AUDIT_RESOURCES.PUBLICATION_EXTERNE,
          resourceId: creee.id,
          actorUserId: acteur.userId,
          before: null,
          after: {
            demandeId,
            plateforme: creee.platform,
            lienOffre: creee.offerUrl,
            publieeLe,
            clotureLePrevue,
          },
        },
        tx,
      );

      return creee;
    });

    return vueDe(ligne, 'OUVERTE_EXTERNE', aujourdhui);
  }

  /**
   * Clôturer une offre (`CA-4`, `RG-POS-03`).
   *
   * **Elle ne clôt pas le poste** : un recrutement peut tenir sur deux
   * plateformes, et retirer l'une n'arrête pas l'autre. Déclarer le poste
   * pourvu reste le geste `pourvoir`, qui existe depuis `HRP-106` — les
   * confondre aurait fait d'un ménage de liens une fin de recrutement.
   */
  async cloturer(
    demandeId: string,
    publicationId: string,
    input: CloturerPublicationInput,
    acteur: ActeurAutorise,
    maintenant = new Date(),
  ): Promise<PublicationExterne> {
    const poste = await this.postes.pourPublication(demandeId, acteur);
    const avant = await this.lire(demandeId, publicationId);

    if (avant.status !== 'EN_LIGNE') {
      throw ApiException.conflict(REFUS_PUBLICATION.DEJA_CLOTUREE, [
        {
          field: 'statut',
          rule: REFUS_PUBLICATION.DEJA_CLOTUREE,
          params: { statut: avant.status },
        },
      ]);
    }

    const issue = input.issue as StatutPublication;

    const ligne = await this.prisma.db.$transaction(async (tx) => {
      /*
       * La concurrence se tranche **en base** par le statut de départ
       * (`HRP-062`, `HRP-082`, même technique) : deux onglets ouverts sur la
       * même offre ne la clôturent pas deux fois sous deux issues.
       */
      const touchees = await tx.externalPosting.updateMany({
        where: { id: publicationId, status: 'EN_LIGNE' },
        data: { status: issue, closedAt: maintenant },
      });
      if (touchees.count === 0) {
        throw ApiException.conflict(REFUS_PUBLICATION.DEJA_CLOTUREE, [
          { field: 'statut', rule: REFUS_PUBLICATION.DEJA_CLOTUREE },
        ]);
      }

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CLOTURER_PUBLICATION,
          resourceType: AUDIT_RESOURCES.PUBLICATION_EXTERNE,
          resourceId: publicationId,
          actorUserId: acteur.userId,
          before: { statut: avant.status },
          after: { statut: issue, demandeId, plateforme: avant.platform },
          reason: input.commentaire ?? null,
        },
        tx,
      );

      return tx.externalPosting.findFirstOrThrow({
        where: { id: publicationId },
        select: SELECTION_PUBLICATION,
      });
    });

    return vueDe(ligne, poste.status, jourIso(maintenant));
  }

  /**
   * Prolonger une offre encore en ligne.
   *
   * **La date avance, elle ne s'efface pas** : « prolonger » est le geste que
   * `POS-EXT-001` nomme, et le refus d'une offre close dit quoi faire à la
   * place plutôt que de rester une impasse (`HRP-109`, même soin).
   */
  async prolonger(
    demandeId: string,
    publicationId: string,
    input: ProlongerPublicationInput,
    acteur: ActeurAutorise,
    maintenant = new Date(),
  ): Promise<PublicationExterne> {
    const poste = await this.postes.pourPublication(demandeId, acteur);
    const avant = await this.lire(demandeId, publicationId);

    if (avant.status !== 'EN_LIGNE') {
      throw ApiException.conflict(REFUS_PUBLICATION.PROLONGATION_IMPOSSIBLE, [
        {
          field: 'statut',
          rule: REFUS_PUBLICATION.PROLONGATION_IMPOSSIBLE,
          params: { statut: avant.status },
        },
      ]);
    }

    const ligne = await this.prisma.db.$transaction(async (tx) => {
      const modifiee = await tx.externalPosting.update({
        where: { id: publicationId },
        data: { plannedCloseOn: new Date(`${input.clotureLePrevue}T00:00:00.000Z`) },
        select: SELECTION_PUBLICATION,
      });

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.PROLONGER_PUBLICATION,
          resourceType: AUDIT_RESOURCES.PUBLICATION_EXTERNE,
          resourceId: publicationId,
          actorUserId: acteur.userId,
          before: { clotureLePrevue: jourOuNull(avant.plannedCloseOn) },
          after: { clotureLePrevue: input.clotureLePrevue, demandeId },
        },
        tx,
      );

      return modifiee;
    });

    return vueDe(ligne, poste.status, jourIso(maintenant));
  }

  /**
   * Une offre **de ce poste**, ou 404.
   *
   * L'identifiant du poste est recoupé avec celui de l'offre : une offre
   * d'un autre poste n'est pas lue puis refusée, elle n'est pas lue
   * (`HRP-081`, `HRP-090`, le filtre est dans le `where`).
   */
  private async lire(demandeId: string, publicationId: string) {
    const ligne = await this.prisma.db.externalPosting.findFirst({
      where: { id: publicationId, jobRequestId: demandeId },
      select: SELECTION_PUBLICATION,
    });
    if (ligne === null) throw ApiException.notFound('publication_externe');
    return ligne;
  }
}

/**
 * Ce qu'une publication laisse voir.
 *
 * **Aucun champ de candidat** (`CA-8`, `RG-POS-04`) — et le `select` ne les
 * demande pas davantage, puisqu'il n'y a pas de colonne : la question est
 * fermée par la forme de la table, pas par la projection.
 */
const SELECTION_PUBLICATION = {
  id: true,
  platform: true,
  offerUrl: true,
  publishedOn: true,
  plannedCloseOn: true,
  closedAt: true,
  status: true,
  recordedBy: { select: { employee: { select: { firstName: true, lastName: true } } } },
} as const;

interface LignePublication {
  id: string;
  platform: string;
  offerUrl: string;
  publishedOn: Date;
  plannedCloseOn: Date | null;
  closedAt: Date | null;
  status: string;
  recordedBy: { employee: { firstName: string; lastName: string } | null } | null;
}

/** La ligne de base vers le contrat partagé. Une seule traduction. */
function vueDe(
  ligne: LignePublication,
  statutPoste: StatutDemandePoste,
  aujourdhui: string,
): PublicationExterne {
  const statut = ligne.status as StatutPublication;
  const clotureLePrevue = jourOuNull(ligne.plannedCloseOn);

  return {
    id: ligne.id,
    plateforme: ligne.platform,
    lienOffre: ligne.offerUrl,
    publieeLe: jourIso(ligne.publishedOn),
    clotureLePrevue,
    clotureeLe: jourOuNull(ligne.closedAt),
    statut,
    enregistreePar:
      ligne.recordedBy?.employee == null
        ? null
        : `${ligne.recordedBy.employee.firstName} ${ligne.recordedBy.employee.lastName}`,
    // `CA-5` — calculé au serveur, sur **une** horloge pour tout l'écran
    // (`HRP-096`, `HRP-108`) : l'horloge d'un poste mal réglé ne décide de
    // rien (`HRP-046`).
    aCloturer: motifACloturer(
      {
        statut,
        clotureLePrevue,
        posteTermine: statutPoste === 'POURVUE' || statutPoste === 'CLOSE',
      },
      aujourdhui,
    ),
  };
}

function jourIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function jourOuNull(date: Date | null): string | null {
  return date === null ? null : jourIso(date);
}
