import { Injectable } from '@nestjs/common';
import {
  DOMAINS,
  FLUX_PAIE_DELAI_STABILISATION_MS,
  REFUS_PAIE,
  decalerDeJours,
  type ApercuExportPaie,
  type ElementPaie,
  type ExportPaie,
  type FluxPaie,
  type NatureElementPaie,
  type PeriodePaieInput,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/** Une position dans le flux : l'instant d'enregistrement, puis l'identifiant. */
interface Position {
  at: Date;
  id: string;
}

interface Fenetre {
  /** Bornes d'enregistrement, la fin exclue. */
  debut?: Date;
  fin: Date;
  apres?: Position;
  matricule?: string;
  limite?: number;
}

interface Brut {
  position: Position;
  /** `null` : la ligne fait avancer le curseur sans rien produire. */
  element: ElementPaie | null;
}

/**
 * Les éléments de paie (`HRP-134`, `CA-1`, `CA-7`) — **une seule définition**
 * pour l'export de l'écran, l'API de service et son flux d'événements : trois
 * faces d'une même notion (`HRP-097`), sans quoi le fichier et l'API
 * finiraient par ne pas transmettre les mêmes jours.
 *
 * **Rien n'est stocké.** Un congé pris est un mouvement `PRISE` du registre
 * des soldes (`HRP-058`), une restitution est la `LIBERATION` qui le suit — et
 * ce registre est déjà en ajout seul et horodaté : une annulation postérieure
 * à un export y écrit une ligne nouvelle, qui tombe dans l'export suivant
 * **comme une correction** sans qu'on ait eu à mémoriser ce qui était parti.
 * `CA-7` n'est pas une règle ajoutée, c'est la forme du registre.
 *
 * La portée n'est **pas levée** : à l'écran, un responsable RH d'un site
 * exporte son site ; un jeton, qui ne porte aucune portée d'attribution, lit
 * toute son entreprise — et rien d'une autre, l'isolation (`HRP-011`) étant
 * posée par le contexte que son jeton a ouvert (`CA-5`).
 */
@Injectable()
export class ElementsPaieService {
  constructor(private readonly prisma: PrismaService) {}

  /** `CA-1` — les éléments enregistrés dans la période, bornes incluses. */
  async periode(
    periode: PeriodePaieInput,
    modules: readonly string[],
    matricule?: string,
    maintenant: Date = new Date(),
  ): Promise<ExportPaie> {
    if (matricule !== undefined) await this.exigerMatricule(matricule);

    const fermes = domainesFermes(modules);
    const bruts = await this.lire(
      {
        debut: debutDuJour(periode.du),
        fin: debutDuJour(decalerDeJours(periode.au, 1)),
        ...(matricule !== undefined ? { matricule } : {}),
      },
      fermes,
    );

    return {
      periode: { du: periode.du, au: periode.au, bornes: 'INCLUSES' },
      genereLe: maintenant.toISOString(),
      domainesFermes: fermes,
      elements: bruts.flatMap((brut) => (brut.element === null ? [] : [brut.element])),
    };
  }

  /** Ce que l'export contiendrait — des compteurs, aucune ligne. */
  async apercu(periode: PeriodePaieInput, modules: readonly string[]): Promise<ApercuExportPaie> {
    const { elements, domainesFermes: fermes } = await this.periode(periode, modules);
    return {
      periode: { du: periode.du, au: periode.au },
      domainesFermes: fermes,
      conges: elements.filter((e) => e.nature === 'CONGE' && e.sens === 'INITIAL').length,
      primes: elements.filter((e) => e.nature === 'PRIME').length,
      corrections: elements.filter((e) => e.sens === 'CORRECTION').length,
      matricules: new Set(elements.map((e) => e.matricule)).size,
    };
  }

  /**
   * Les notifications d'événements, **en flux à lire** plutôt qu'en appels
   * sortants : ce qui a été acté depuis le dernier curseur. Le flux s'arrête
   * une minute avant maintenant (`FLUX_PAIE_DELAI_STABILISATION_MS`) — un
   * mouvement horodaté à l'insertion peut être validé après un plus récent,
   * et un curseur passé entre les deux l'aurait sauté pour toujours.
   */
  async flux(
    apres: string | undefined,
    limite: number,
    modules: readonly string[],
    maintenant: Date = new Date(),
  ): Promise<FluxPaie> {
    const position = apres === undefined ? undefined : lireCurseur(apres);
    const fermes = domainesFermes(modules);
    const bruts = await this.lire(
      {
        fin: new Date(maintenant.getTime() - FLUX_PAIE_DELAI_STABILISATION_MS),
        ...(position !== undefined ? { apres: position } : {}),
        limite,
      },
      fermes,
    );

    const lus = bruts.slice(0, limite);
    const dernier = lus.at(-1);
    return {
      elements: lus.flatMap((brut) => (brut.element === null ? [] : [brut.element])),
      curseur: dernier === undefined ? (apres ?? null) : ecrireCurseur(dernier.position),
      complet: bruts.length <= limite,
      domainesFermes: fermes,
    };
  }

  /** `CA-5` — un matricule inconnu de **cette** entreprise est un 404. */
  private async exigerMatricule(matricule: string): Promise<void> {
    const employe = await this.prisma.db.employee.findFirst({
      where: { employeeNumber: matricule },
      select: { id: true },
    });
    if (employe === null) throw ApiException.notFound('Employee');
  }

  /**
   * Les deux sources fusionnées par position. Chacune est lue jusqu'à
   * `limite + 1` lignes : la fusion en garde `limite`, et la ligne de plus
   * dit s'il en reste.
   */
  private async lire(fenetre: Fenetre, fermes: readonly NatureElementPaie[]): Promise<Brut[]> {
    const [conges, primes] = await Promise.all([
      fermes.includes('CONGE') ? Promise.resolve([]) : this.conges(fenetre),
      fermes.includes('PRIME') ? Promise.resolve([]) : this.primes(fenetre),
    ]);
    const fusion = [...conges, ...primes].sort((a, b) => comparer(a.position, b.position));
    return fenetre.limite === undefined ? fusion : fusion.slice(0, fenetre.limite + 1);
  }

  /**
   * Une prise est un mouvement `PRISE` ; une restitution, une `LIBERATION`
   * **postérieure** à la prise de la même demande. Celle qui la précède
   * défait seulement la réservation : la validation écrit une libération
   * puis une prise dans la même transaction, donc au même instant, et seule
   * une libération strictement plus tardive rend des jours pris.
   */
  private async conges(fenetre: Fenetre): Promise<Brut[]> {
    const lignes = await this.prisma.db.leaveBalanceMovement.findMany({
      where: {
        requestId: { not: null },
        nature: { in: ['PRISE', 'LIBERATION'] },
        AND: [
          { createdAt: { lt: fenetre.fin } },
          ...(fenetre.debut !== undefined ? [{ createdAt: { gte: fenetre.debut } }] : []),
          ...(fenetre.apres !== undefined ? [apres(fenetre.apres)] : []),
        ],
        ...(fenetre.matricule !== undefined
          ? { employee: { employeeNumber: fenetre.matricule } }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      ...(fenetre.limite !== undefined ? { take: fenetre.limite + 1 } : {}),
      select: {
        id: true,
        nature: true,
        quantityHalfDays: true,
        createdAt: true,
        requestId: true,
        employee: { select: { employeeNumber: true } },
        leaveType: { select: { code: true, name: true } },
        request: {
          select: {
            startDate: true,
            endDate: true,
            movements: {
              where: { nature: 'PRISE' },
              orderBy: { createdAt: 'asc' },
              take: 1,
              select: { createdAt: true },
            },
          },
        },
      },
    });

    return lignes.map((ligne) => {
      const position = { at: ligne.createdAt, id: ligne.id };
      const prise = ligne.request?.movements[0]?.createdAt;
      const restitution =
        ligne.nature === 'LIBERATION' &&
        prise !== undefined &&
        prise.getTime() < ligne.createdAt.getTime();

      if ((ligne.nature !== 'PRISE' && !restitution) || ligne.request === null) {
        return { position, element: null };
      }

      return {
        position,
        element: {
          id: ligne.id,
          nature: 'CONGE',
          sens: ligne.nature === 'PRISE' ? 'INITIAL' : 'CORRECTION',
          reference: ligne.requestId ?? '',
          matricule: ligne.employee.employeeNumber,
          code: ligne.leaveType.code,
          libelle: ligne.leaveType.name,
          debut: dateCivile(ligne.request.startDate),
          fin: dateCivile(ligne.request.endDate),
          // Les quantités du registre sont celles du solde : une prise est
          // négative, une restitution positive. Vues de la paie, c'est
          // l'inverse — des jours d'absence, puis des jours rendus.
          demiJournees: -ligne.quantityHalfDays,
          montantCentimes: null,
          devise: null,
          enregistreLe: ligne.createdAt.toISOString(),
        },
      };
    });
  }

  /**
   * Une prime autorisée (`HRP-122`) — versée ou non : le versement est un
   * fait hors plateforme (`HRP-125`), et c'est l'autorisation qu'un système
   * de paie vient chercher. Une autorisation ne se défait pas (`AUTORISEE`
   * ne mène qu'à `VERSEE`) : une prime n'a pas de correction.
   */
  private async primes(fenetre: Fenetre): Promise<Brut[]> {
    const [lignes, devise] = await Promise.all([
      this.prisma.db.bonusRecommendation.findMany({
        where: {
          status: { in: ['AUTORISEE', 'VERSEE'] },
          amountCents: { not: null },
          AND: [
            { authorizedAt: { lt: fenetre.fin } },
            ...(fenetre.debut !== undefined ? [{ authorizedAt: { gte: fenetre.debut } }] : []),
            ...(fenetre.apres !== undefined ? [apresAutorisation(fenetre.apres)] : []),
          ],
          ...(fenetre.matricule !== undefined
            ? { employee: { employeeNumber: fenetre.matricule } }
            : {}),
        },
        orderBy: [{ authorizedAt: 'asc' }, { id: 'asc' }],
        ...(fenetre.limite !== undefined ? { take: fenetre.limite + 1 } : {}),
        select: {
          id: true,
          amountCents: true,
          authorizedAt: true,
          employee: { select: { employeeNumber: true } },
          campaign: { select: { name: true } },
        },
      }),
      this.devise(),
    ]);

    return lignes.flatMap((ligne) => {
      if (ligne.authorizedAt === null) return [];
      return [
        {
          position: { at: ligne.authorizedAt, id: ligne.id },
          element: {
            id: ligne.id,
            nature: 'PRIME' as const,
            sens: 'INITIAL' as const,
            reference: ligne.id,
            matricule: ligne.employee.employeeNumber,
            code: null,
            libelle: ligne.campaign.name,
            debut: null,
            fin: null,
            demiJournees: null,
            montantCentimes: ligne.amountCents,
            devise,
            enregistreLe: ligne.authorizedAt.toISOString(),
          },
        },
      ];
    });
  }

  private async devise(): Promise<string> {
    const entreprise = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.tenant.findUnique({
          where: { id: requireTenantId() },
          select: { currency: true },
        }),
    );
    return entreprise?.currency ?? 'EUR';
  }
}

/** Un module fermé (`HRP-021`) ne sort pas par la paie — et le fichier le dit. */
export function domainesFermes(modules: readonly string[]): NatureElementPaie[] {
  const fermes: NatureElementPaie[] = [];
  if (!modules.includes(DOMAINS.CONGES)) fermes.push('CONGE');
  if (!modules.includes(DOMAINS.PRIMES)) fermes.push('PRIME');
  return fermes;
}

function apres(position: Position): object {
  return {
    OR: [{ createdAt: { gt: position.at } }, { createdAt: position.at, id: { gt: position.id } }],
  };
}

function apresAutorisation(position: Position): object {
  return {
    OR: [
      { authorizedAt: { gt: position.at } },
      { authorizedAt: position.at, id: { gt: position.id } },
    ],
  };
}

function comparer(a: Position, b: Position): number {
  const ecart = a.at.getTime() - b.at.getTime();
  if (ecart !== 0) return ecart;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function debutDuJour(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

function dateCivile(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Le curseur est **opaque** pour le tiers — base64url d'une position — mais
 * pas secret : il ne désigne qu'un instant et un identifiant de ligne que le
 * flux a déjà rendus. Un curseur illisible est refusé, jamais remis à zéro :
 * relire depuis le début enverrait deux fois toute la paie.
 */
export function ecrireCurseur(position: Position): string {
  return Buffer.from(JSON.stringify([position.at.toISOString(), position.id])).toString(
    'base64url',
  );
}

export function lireCurseur(curseur: string): Position {
  try {
    const brut: unknown = JSON.parse(Buffer.from(curseur, 'base64url').toString('utf8'));
    if (
      Array.isArray(brut) &&
      brut.length === 2 &&
      typeof brut[0] === 'string' &&
      typeof brut[1] === 'string' &&
      /^[0-9a-f-]{36}$/u.test(brut[1])
    ) {
      const at = new Date(brut[0]);
      if (!Number.isNaN(at.getTime())) return { at, id: brut[1] };
    }
  } catch {
    // Rendu ci-dessous, comme tout curseur illisible.
  }
  throw ApiException.validation([{ field: 'apres', rule: REFUS_PAIE.CURSEUR_INVALIDE }]);
}
