import { randomUUID } from 'node:crypto';
import {
  chargeDeSynthese,
  phrasesVerifiables,
  type ActivationSyntheseInput,
  type EffectiveRights,
  type MotifEchecSynthese,
  type PhraseSynthese,
  type PolitiqueSynthese,
  type PorteSynthese,
  type SelecteurTableauDeBord,
  type SyntheseRapport,
} from '@hrp/shared';
import { Inject, Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { ApiException } from '../../common/errors/api-exception';
import { createLogger } from '../../common/logger/logger';
import { requireTenantId } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { IndicateursService } from '../indicateurs.service';
import { FOURNISSEUR_SYNTHESE, type FournisseurSynthese } from './fournisseur';

const logger = createLogger('synthese-rapports');

/** Au-delà, le rédacteur est réputé indisponible (`CA-9`). */
const DELAI_REDACTION_MS = 20_000;

const NOM = {
  email: true,
  employee: { select: { firstName: true, lastName: true } },
} as const;

/**
 * Synthèses de rapports (`HRP-131`).
 *
 * **Le service ne calcule rien.** Il demande le tableau de bord à
 * `IndicateursService` — sous la portée de la porte empruntée, avec les
 * droits de l'appelant (`HRP-095`, `HRP-096`) —, le réduit en charge par la
 * fonction pure `chargeDeSynthese`, la confie au rédacteur et ne garde que
 * les phrases qui citent leurs faits. Un second moteur aurait été la seconde
 * définition que `RG-REP-01` existe pour empêcher.
 */
@Injectable()
export class SyntheseRapportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly indicateurs: IndicateursService,
    @Inject(FOURNISSEUR_SYNTHESE) private readonly fournisseur: FournisseurSynthese,
  ) {}

  // -------------------------------------------------------------------------
  // Politique — CA-7
  // -------------------------------------------------------------------------

  async politique(): Promise<PolitiqueSynthese> {
    const entreprise = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.tenant.findUnique({
          where: { id: requireTenantId() },
          select: {
            reportSummaryEnabled: true,
            reportSummaryProvider: true,
            reportSummaryAcceptedAt: true,
            reportSummaryAcceptedBy: { select: NOM },
          },
        }),
    );
    const acceptePourLuiCi =
      entreprise?.reportSummaryProvider === this.fournisseur.descripteur.code;
    const activee = entreprise?.reportSummaryEnabled === true;
    const compte = entreprise?.reportSummaryAcceptedBy ?? null;
    return {
      active: activee && acceptePourLuiCi,
      fournisseur: this.fournisseur.descripteur,
      conditionsARenouveler: activee && !acceptePourLuiCi,
      activeeLe: activee ? (entreprise?.reportSummaryAcceptedAt?.toISOString() ?? null) : null,
      activeeParNom:
        activee && compte
          ? compte.employee
            ? `${compte.employee.firstName} ${compte.employee.lastName}`
            : compte.email
          : null,
    };
  }

  async definirPolitique(
    entree: ActivationSyntheseInput,
    acteurUserId: string,
  ): Promise<PolitiqueSynthese> {
    const avant = await this.politique();
    if (entree.active && entree.fournisseur !== this.fournisseur.descripteur.code) {
      throw ApiException.validation([
        {
          field: 'fournisseur',
          rule: 'synthese-fournisseur-inconnu',
          params: { attendu: this.fournisseur.descripteur.code },
        },
      ]);
    }
    if (avant.active === entree.active) return avant;

    const tenantId = requireTenantId();
    const descripteur = this.fournisseur.descripteur;
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.tenant.update({
            where: { id: tenantId },
            data: entree.active
              ? {
                  reportSummaryEnabled: true,
                  reportSummaryProvider: descripteur.code,
                  reportSummaryAcceptedAt: new Date(),
                  reportSummaryAcceptedByUserId: acteurUserId,
                }
              : { reportSummaryEnabled: false },
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.MODIFIER,
              resourceType: AUDIT_RESOURCES.ENTREPRISE,
              resourceId: tenantId,
              actorUserId: acteurUserId,
              before: { synthesesRapports: avant.active },
              after: {
                synthesesRapports: entree.active,
                ...(entree.active
                  ? {
                      fournisseur: descripteur.code,
                      region: descripteur.region,
                      transmissionExterne: descripteur.transmissionExterne,
                    }
                  : {}),
              },
              reason: entree.active
                ? 'synthèses de rapports activées, conditions du fournisseur acceptées'
                : 'synthèses de rapports désactivées',
            },
            tx,
          );
        }),
    );
    return this.politique();
  }

  // -------------------------------------------------------------------------
  // Génération — CA-1 à CA-9
  // -------------------------------------------------------------------------

  async generer(
    porte: PorteSynthese,
    selecteur: SelecteurTableauDeBord,
    droits: EffectiveRights,
    acteurUserId: string,
  ): Promise<SyntheseRapport> {
    const politique = await this.politique();
    if (!politique.active) {
      // `CA-7` — 409 : la demande est bien formée, c'est l'entreprise qui
      // n'a pas ouvert la fonction (`HRP-061`, même partage).
      throw ApiException.conflict('Report summaries are not enabled', [
        {
          field: 'politique',
          rule: politique.conditionsARenouveler
            ? 'synthese-conditions-a-renouveler'
            : 'synthese-desactivee',
        },
      ]);
    }

    // `CA-1`, `CA-4` — le tableau de bord de l'appelant, sous sa portée et
    // déjà passé au seuil ; la charge n'en garde que ce qui est affichable.
    const bord = await this.indicateurs.tableauDeBord(selecteur, droits);
    const { charge, exclus, lignesExclues } = chargeDeSynthese(bord, porte);

    let phrases: PhraseSynthese[] = [];
    let phrasesEcartees = 0;
    let motifEchec: MotifEchecSynthese | null = null;

    if (charge.faits.length === 0) {
      motifEchec = 'AUCUN_INDICATEUR';
    } else {
      try {
        const brut = await avecDelai(this.fournisseur.rediger(charge), DELAI_REDACTION_MS);
        const verifiees = phrasesVerifiables(brut, charge);
        phrases = verifiees.retenues;
        phrasesEcartees = verifiees.ecartees;
        if (phrases.length === 0) motifEchec = 'AUCUNE_PHRASE_VERIFIABLE';
      } catch (cause: unknown) {
        // `CA-9` — un échec est une **réponse**, pas une panne : le tableau
        // de bord ne dépend pas de la synthèse, et l'écran le dit.
        logger.error('Synthèse : le rédacteur a échoué', {
          fournisseur: this.fournisseur.descripteur.code,
          error: cause instanceof Error ? cause.message : String(cause),
        });
        motifEchec = 'FOURNISSEUR_INDISPONIBLE';
      }
    }

    const id = randomUUID();
    const indicateursTransmis = [...new Set(charge.faits.map((fait) => fait.code))];

    // `CA-8` — demandeur, périmètre, indicateurs. **Jamais le texte** : la
    // synthèse se régénère, et un journal qui la recopierait en ferait un
    // second exemplaire, conservé plus longtemps (`HRP-111`, `HRP-130`).
    // Hors transaction : il n'y a rien d'autre à écrire, et une trace qui
    // échoue fait échouer la réponse — une génération sans trace n'existe pas.
    await this.audit.consigner({
      action: AUDIT_ACTIONS.SYNTHETISER,
      resourceType: AUDIT_RESOURCES.SYNTHESE_RAPPORT,
      resourceId: id,
      actorUserId: acteurUserId,
      before: null,
      after: {
        porte,
        periode: { debut: bord.periode.debut, fin: bord.periode.fin },
        instant: bord.instant,
        perimetre: {
          departementId: selecteur.departementId ?? null,
          siteId: selecteur.siteId ?? null,
        },
        indicateurs: indicateursTransmis,
        faitsTransmis: charge.faits.length,
        exclus: exclus.map((exclu) => ({ code: exclu.code, motif: exclu.motif })),
        lignesExclues,
        fournisseur: this.fournisseur.descripteur.code,
        transmissionExterne: this.fournisseur.descripteur.transmissionExterne,
        statut: motifEchec === null ? 'GENEREE' : 'ECHEC',
        motifEchec,
        phrases: phrases.length,
        phrasesEcartees,
      },
    });

    return {
      id,
      statut: motifEchec === null ? 'GENEREE' : 'ECHEC',
      motifEchec,
      generationAutomatique: true,
      fournisseur: this.fournisseur.descripteur.nom,
      genereeLe: new Date().toISOString(),
      porte,
      periode: bord.periode,
      instant: bord.instant,
      perimetre: bord.perimetre,
      phrases,
      sources: charge.faits,
      exclus,
      lignesExclues,
      phrasesEcartees,
    };
  }
}

async function avecDelai<T>(promesse: Promise<T>, delaiMs: number): Promise<T> {
  let minuterie: NodeJS.Timeout | undefined;
  const expiration = new Promise<never>((_, rejeter) => {
    minuterie = setTimeout(() => {
      rejeter(new Error(`Délai de rédaction dépassé (${String(delaiMs)} ms)`));
    }, delaiMs);
  });
  try {
    return await Promise.race([promesse, expiration]);
  } finally {
    clearTimeout(minuterie);
  }
}
