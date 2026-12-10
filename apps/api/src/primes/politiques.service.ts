import {
  COLONNES_RECOMMANDATION_PRIME,
  REFUS_POLITIQUE_PRIME,
  TABLE_RECOMMANDATION_PRIME,
  etatBareme,
  type EnregistrerPolitiquePrimeInput,
  type PolitiquePrime,
  type TrancheMultiplicateur,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Politique de primes (HRP-117, `EXI-PRI-01`, `RG-PRI-01`).
 *
 * Six décisions portent ce service.
 *
 * **L'immuabilité est conditionnelle à l'usage** (`HRP-075`, même forme, à
 * l'inverse de `HRP-056`, `HRP-067` et `HRP-113` qui versionnent à chaque
 * enregistrement) : une politique que personne n'a utilisée se modifie
 * librement — une politique de primes se construit tranche par tranche et à
 * plusieurs mains, et exiger une version à chaque virgule aurait noyé les
 * vraies versions dans le bruit. **Ce qui fige est l'usage, pas la
 * publication** : dès la première recommandation, on en tire une version
 * (`CA-4`).
 *
 * **L'usage se compte, il ne se stocke pas** (`HRP-075`, `HRP-109`), et le
 * comptage décrit `bonus_recommendation` **avant que la table existe** :
 * `HRP-120` n'aura rien à changer ici ni dans la base.
 *
 * **Le barème est vérifié par la fonction du domaine** (`etatBareme`) et non
 * par une seconde règle écrite ici : l'écran de `HRP-118` affichera en
 * direct ce qui manque avec cette même fonction, et deux calculs séparés
 * auraient fini par se contredire devant un bouton qui refuse (`HRP-076`,
 * même engagement). Le refus **nomme les bornes** : sur dix tranches,
 * retrouver à la main laquelle chevauche laquelle est le travail qu'un
 * message doit éviter.
 *
 * **Versionner et dupliquer sont deux gestes** (`HRP-075`, `HRP-098`,
 * `HRP-109`) : l'un garde la lignée, l'autre en ouvre une neuve. Les
 * confondre ferait de « Prime annuelle » la version 7 de « Prime d'essai ».
 *
 * **Aucun `DELETE`** : une politique s'archive, utilisée ou non (`HRP-033`,
 * `HRP-109`) — deux gestes pour le même résultat auraient laissé choisir
 * celui qui perd la trace.
 *
 * **Le vocabulaire est celui de `RG-PRI-01`** : on recommande, on ne paie
 * pas. Aucun nom de ce service ne dit « paiement » ni « versement », et le
 * versement reste hors plateforme (`CA-7`).
 */
@Injectable()
export class PolitiquesPrimeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Le catalogue : **la dernière version de chaque lignée** (`HRP-109`).
   *
   * Les précédentes s'atteignent par `versions` — les montrer toutes ferait
   * d'un catalogue de quatre politiques une liste de quarante lignes, où la
   * version en vigueur ne se distingue plus.
   */
  async lister(archivees: boolean): Promise<PolitiquePrime[]> {
    const lignes = await this.prisma.db.bonusPolicy.findMany({
      where: archivees ? {} : { status: { not: 'ARCHIVEE' } },
      orderBy: [{ lineageId: 'asc' }, { version: 'desc' }],
      include: { tiers: { orderBy: { scoreMinHundredths: 'asc' } } },
    });

    const dernieres = new Map<string, (typeof lignes)[number]>();
    for (const ligne of lignes) {
      if (!dernieres.has(ligne.lineageId)) dernieres.set(ligne.lineageId, ligne);
    }

    const retenues = [...dernieres.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    return this.projeter(retenues);
  }

  /** Toutes les versions d'une lignée, de la plus récente à la première. */
  async versions(id: string): Promise<PolitiquePrime[]> {
    const reference = await this.charger(id);
    const lignes = await this.prisma.db.bonusPolicy.findMany({
      where: { lineageId: reference.lineageId },
      orderBy: { version: 'desc' },
      include: { tiers: { orderBy: { scoreMinHundredths: 'asc' } } },
    });
    return this.projeter(lignes);
  }

  async lire(id: string): Promise<PolitiquePrime> {
    return (await this.projeter([await this.charger(id)]))[0] as PolitiquePrime;
  }

  /** `CA-1` — créer une politique, toujours en brouillon. */
  async creer(entree: EnregistrerPolitiquePrimeInput, acteurId: string): Promise<PolitiquePrime> {
    this.refuserBaremeInvalide(entree.tranches);

    const cree = await this.prisma.db.$transaction(async (tx) => {
      const politique = await tx.bonusPolicy.create({
        data: {
          tenantId: requireTenantId(),
          // La lignée naît avec sa première version et porte son identifiant.
          lineageId: crypto.randomUUID(),
          version: 1,
          status: 'BROUILLON',
          createdByUserId: acteurId,
          ...this.donnees(entree),
        },
      });
      // La lignée est l'identifiant de la **première** version : un second
      // `update` aurait laissé, entre les deux, une ligne dont la lignée ne
      // désigne rien.
      const avecLignee = await tx.bonusPolicy.update({
        where: { id: politique.id },
        data: { lineageId: politique.id },
      });
      await this.ecrireTranches(tx, avecLignee.id, entree.tranches);

      const resultat = await this.relireDans(tx, avecLignee.id);
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.POLITIQUE_PRIME,
          resourceId: resultat.id,
          actorUserId: acteurId,
          before: null,
          after: pourAudit(resultat),
        },
        tx,
      );
      return resultat;
    });

    return cree;
  }

  /**
   * `CA-4` — enregistrer une politique **non utilisée**.
   *
   * Utilisée, le refus **nomme le geste de remplacement** (`HRP-109`) : un
   * 409 qui ne dit pas quoi faire envoie chercher un droit qui n'existe pas.
   */
  async modifier(
    id: string,
    entree: EnregistrerPolitiquePrimeInput,
    acteurId: string,
  ): Promise<PolitiquePrime> {
    this.refuserBaremeInvalide(entree.tranches);
    const avant = await this.lire(id);
    this.refuserSiFigee(avant);

    return this.prisma.db.$transaction(async (tx) => {
      await tx.bonusPolicy.update({ where: { id }, data: this.donnees(entree) });
      await tx.bonusPolicyTier.deleteMany({ where: { policyId: id } });
      await this.ecrireTranches(tx, id, entree.tranches);

      const apres = await this.relireDans(tx, id);
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.MODIFIER,
          resourceType: AUDIT_RESOURCES.POLITIQUE_PRIME,
          resourceId: id,
          actorUserId: acteurId,
          before: pourAudit(avant),
          after: pourAudit(apres),
        },
        tx,
      );
      return apres;
    });
  }

  /**
   * `CA-4` — en tirer une **version**, qui garde la lignée.
   *
   * Les recommandations déjà émises restent rattachées à la version qui les
   * a produites : rien ne les touche, parce que rien ne les référence ici.
   */
  async versionner(
    id: string,
    entree: EnregistrerPolitiquePrimeInput,
    acteurId: string,
  ): Promise<PolitiquePrime> {
    this.refuserBaremeInvalide(entree.tranches);
    const source = await this.charger(id);

    return this.prisma.db.$transaction(async (tx) => {
      /*
       * Le rang se calcule **dans la transaction qui écrit** et l'index
       * unique `(entreprise, lignée, version)` tranche la concurrence
       * (`HRP-067`, `HRP-109`) : deux versions tirées en même temps ne
       * peuvent pas porter le même numéro.
       */
      const derniere = await tx.bonusPolicy.findFirst({
        where: { lineageId: source.lineageId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });

      const creee = await tx.bonusPolicy.create({
        data: {
          tenantId: requireTenantId(),
          lineageId: source.lineageId,
          version: (derniere?.version ?? source.version) + 1,
          // Une version naît **en brouillon** : on versionne pour écrire.
          status: 'BROUILLON',
          createdByUserId: acteurId,
          ...this.donnees(entree),
        },
      });
      await this.ecrireTranches(tx, creee.id, entree.tranches);

      const resultat = await this.relireDans(tx, creee.id);
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.VERSIONNER,
          resourceType: AUDIT_RESOURCES.POLITIQUE_PRIME,
          resourceId: resultat.id,
          actorUserId: acteurId,
          before: { politiqueSourceId: source.id, version: source.version },
          after: pourAudit(resultat),
        },
        tx,
      );
      return resultat;
    });
  }

  /** Dupliquer : une **lignée neuve**, jamais une version (`HRP-098`). */
  async dupliquer(id: string, nom: string, acteurId: string): Promise<PolitiquePrime> {
    const source = await this.lire(id);

    return this.prisma.db.$transaction(async (tx) => {
      const copie = await tx.bonusPolicy.create({
        data: {
          tenantId: requireTenantId(),
          lineageId: crypto.randomUUID(),
          version: 1,
          status: 'BROUILLON',
          createdByUserId: acteurId,
          ...this.donnees({ ...source, nom }),
        },
      });
      const avecLignee = await tx.bonusPolicy.update({
        where: { id: copie.id },
        data: { lineageId: copie.id },
      });
      await this.ecrireTranches(tx, avecLignee.id, source.tranches);

      const resultat = await this.relireDans(tx, avecLignee.id);
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.DUPLIQUER,
          resourceType: AUDIT_RESOURCES.POLITIQUE_PRIME,
          resourceId: resultat.id,
          actorUserId: acteurId,
          before: { politiqueSourceId: source.id },
          after: pourAudit(resultat),
        },
        tx,
      );
      return resultat;
    });
  }

  /**
   * Mettre une politique en service, ou la retirer.
   *
   * **L'archivage reste permis sur une politique utilisée** : retirer une
   * politique du catalogue ne réécrit rien de ce qu'elle a produit
   * (`HRP-075`, même dérogation, que le déclencheur laisse passer).
   */
  async changerStatut(
    id: string,
    statut: 'ACTIVE' | 'ARCHIVEE',
    acteurId: string,
  ): Promise<PolitiquePrime> {
    const avant = await this.lire(id);
    if (avant.statut === statut) return avant;

    if (statut === 'ACTIVE') {
      // Une politique qu'on met en service doit être complète : la mettre en
      // service avec un trou dans le barème laisserait des scores sans
      // multiplicateur, c'est-à-dire une recommandation impossible à
      // produire au moment où on la demande (`HRP-076`, règle déplacée au
      // geste qui engage).
      this.refuserBaremeInvalide(avant.tranches);
    }

    return this.prisma.db.$transaction(async (tx) => {
      await tx.bonusPolicy.update({ where: { id }, data: { status: statut } });
      const apres = await this.relireDans(tx, id);
      await this.audit.consigner(
        {
          action: statut === 'ACTIVE' ? AUDIT_ACTIONS.ACTIVER : AUDIT_ACTIONS.ARCHIVER,
          resourceType: AUDIT_RESOURCES.POLITIQUE_PRIME,
          resourceId: id,
          actorUserId: acteurId,
          before: { statut: avant.statut },
          after: { statut: apres.statut },
        },
        tx,
      );
      return apres;
    });
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * `CA-2`, `CA-3` — le barème, refusé en **nommant les bornes**.
   *
   * **422 et non 409** (`HRP-076`, même partage) : ici la saisie _est_ en
   * cause, là où l'immuabilité décrit une situation. Et **deux refus et non
   * un** : « il manque la plage 0–25 % » et « deux tranches se disputent
   * 70–80 % » n'appellent pas la même correction (`HRP-076`, `HRP-061`).
   */
  private refuserBaremeInvalide(tranches: readonly TrancheMultiplicateur[]): void {
    if (tranches.length === 0) {
      throw ApiException.validation([
        { field: 'tranches', rule: REFUS_POLITIQUE_PRIME.BAREME_VIDE },
      ]);
    }

    const etat = etatBareme(tranches);
    if (etat.recouvrements.length > 0) {
      throw ApiException.validation(
        etat.recouvrements.map((plage) => ({
          field: 'tranches',
          rule: REFUS_POLITIQUE_PRIME.BAREME_RECOUVREMENT,
          params: { scoreMin: plage.scoreMin, scoreMax: plage.scoreMax },
        })),
      );
    }
    if (etat.trous.length > 0) {
      throw ApiException.validation(
        etat.trous.map((plage) => ({
          field: 'tranches',
          rule: REFUS_POLITIQUE_PRIME.BAREME_TROU,
          params: { scoreMin: plage.scoreMin, scoreMax: plage.scoreMax },
        })),
      );
    }
  }

  /** `CA-4` — le refus dit **quoi faire à la place** (`HRP-109`). */
  private refuserSiFigee(politique: PolitiquePrime): void {
    if (politique.statut === 'ARCHIVEE') {
      throw ApiException.conflict(REFUS_POLITIQUE_PRIME.POLITIQUE_ARCHIVEE, [
        { field: 'statut', rule: REFUS_POLITIQUE_PRIME.POLITIQUE_ARCHIVEE },
      ]);
    }
    if (politique.utilisee) {
      throw ApiException.conflict(REFUS_POLITIQUE_PRIME.POLITIQUE_UTILISEE, [
        {
          field: 'statut',
          rule: REFUS_POLITIQUE_PRIME.POLITIQUE_UTILISEE,
          params: { recommandations: politique.recommandations, geste: 'versionner' },
        },
      ]);
    }
  }

  /**
   * Les colonnes d'une politique, **écrites en un seul endroit**.
   *
   * Création, modification, version et copie passent toutes par ici : quatre
   * tables de correspondance auraient fini par ne pas reporter les mêmes
   * champs, et c'est la copie qui aurait perdu l'ancienneté minimale.
   */
  private donnees(entree: DonneesPolitique) {
    return {
      name: entree.nom,
      eligibleDepartmentIds: [...entree.population.departementIds],
      eligibleGradeIds: [...entree.population.gradeIds],
      eligibleSiteIds: [...entree.population.siteIds],
      minTenureMonths: entree.population.ancienneteMinMois,
      eligibleStatuses: [...entree.population.statuts],
      base: entree.base,
      fixedAmountCents: entree.montantFixe ?? null,
      targetRateHundredths: entree.tauxCible,
      capKind: entree.typePlafond,
      capValue: entree.plafond,
      justificationThresholdHundredths: entree.seuilJustification,
    };
  }

  private async ecrireTranches(
    tx: ClientTransaction,
    policyId: string,
    tranches: readonly TrancheMultiplicateur[],
  ): Promise<void> {
    await tx.bonusPolicyTier.createMany({
      data: tranches.map((tranche) => ({
        tenantId: requireTenantId(),
        policyId,
        scoreMinHundredths: tranche.scoreMin,
        scoreMaxHundredths: tranche.scoreMax,
        multiplierThousandths: tranche.multiplicateur,
      })),
    });
  }

  private async charger(id: string) {
    const politique = await this.prisma.db.bonusPolicy.findFirst({
      where: { id },
      include: { tiers: { orderBy: { scoreMinHundredths: 'asc' } } },
    });
    if (politique === null) throw ApiException.notFound('politique_prime');
    return politique;
  }

  private async relireDans(tx: ClientTransaction, id: string): Promise<PolitiquePrime> {
    const ligne = await tx.bonusPolicy.findFirstOrThrow({
      where: { id },
      include: { tiers: { orderBy: { scoreMinHundredths: 'asc' } } },
    });
    const [projetee] = await this.projeter([ligne], tx);
    return projetee as PolitiquePrime;
  }

  /**
   * `CA-4` — l'usage se **compte** (`HRP-075`, `HRP-109`), en **une seule
   * requête** pour tout le lot : une par ligne aurait été le N+1 écrit en
   * boucle (`HRP-110`, même refus).
   */
  private async projeter(
    lignes: readonly LignePolitique[],
    tx?: ClientTransaction,
  ): Promise<PolitiquePrime[]> {
    const usages = await this.compterRecommandations(
      lignes.map((ligne) => ligne.id),
      tx,
    );

    return lignes.map((ligne) => {
      const recommandations = usages.get(ligne.id) ?? 0;
      return {
        id: ligne.id,
        nom: ligne.name,
        version: ligne.version,
        statut: ligne.status,
        lignee: ligne.lineageId,
        population: {
          departementIds: ligne.eligibleDepartmentIds,
          gradeIds: ligne.eligibleGradeIds,
          siteIds: ligne.eligibleSiteIds,
          ancienneteMinMois: ligne.minTenureMonths,
          statuts: ligne.eligibleStatuses,
        },
        base: ligne.base,
        montantFixe: ligne.fixedAmountCents,
        tauxCible: ligne.targetRateHundredths,
        typePlafond: ligne.capKind,
        plafond: ligne.capValue,
        seuilJustification: ligne.justificationThresholdHundredths,
        tranches: ligne.tiers.map((tier) => ({
          scoreMin: tier.scoreMinHundredths,
          scoreMax: tier.scoreMaxHundredths,
          multiplicateur: tier.multiplierThousandths,
        })),
        // `utilisee` est la **forme courte du même fait**, calculée avec le
        // compte et jamais à côté (`HRP-080`, `HRP-084`) : séparément, un
        // `utilisee` vrai aurait pu côtoyer un compte nul.
        utilisee: recommandations > 0,
        recommandations,
        creeeLe: ligne.createdAt.toISOString(),
      };
    });
  }

  /**
   * Le compte des recommandations, **table décrite avant qu'elle existe**
   * (`HRP-033`, `HRP-075`, `HRP-108`, même technique).
   *
   * `HRP-120` créera la table et ce comptage se mettra à répondre sans
   * qu'une ligne change. PostgreSQL résout le nom d'une table à la
   * **planification** : le `to_regclass` et la requête qui en dépend sont
   * donc en **deux temps**, un `to_regclass` dans la même requête n'aurait
   * rien protégé (`HRP-108`, leçon déjà payée).
   *
   * **Le nom vient de `TABLE_RECOMMANDATION_PRIME`** et n'est plus écrit
   * ici : ce service nommait `recommandation_prime` quand `HRP-087` et la
   * spécification de `HRP-120` disaient `bonus_recommendation`, si bien que
   * ce verrou n'aurait jamais joué — sans bruit, le `to_regclass` étant
   * ouvert par construction (`HRP-119` l'a trouvé et corrigé).
   */
  private async compterRecommandations(
    ids: readonly string[],
    tx?: ClientTransaction,
  ): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const client = tx ?? this.prisma.db;

    const [existence] = await client.$queryRaw<{ presente: boolean }[]>`
      SELECT to_regclass(${`public.${TABLE_RECOMMANDATION_PRIME}`}) IS NOT NULL AS presente
    `;
    if (existence?.presente !== true) return new Map();

    // SQL brut : il traverse l'isolation, `tenant_id` est donc reposé à la
    // main (`HRP-050`, `HRP-099`, `HRP-108`).
    const lignes = await client.$queryRawUnsafe<{ policy_id: string; total: bigint }[]>(
      `SELECT "${COLONNES_RECOMMANDATION_PRIME.politique}", count(*) AS total
         FROM public.${TABLE_RECOMMANDATION_PRIME}
        WHERE "${COLONNES_RECOMMANDATION_PRIME.entreprise}" = $1::uuid
          AND "${COLONNES_RECOMMANDATION_PRIME.politique}" = ANY($2::uuid[])
        GROUP BY "${COLONNES_RECOMMANDATION_PRIME.politique}"`,
      requireTenantId(),
      ids,
    );

    return new Map(lignes.map((ligne) => [ligne.policy_id, Number(ligne.total)]));
  }
}

/** Ce qu'il faut pour écrire une politique, quel que soit le geste. */
type DonneesPolitique = Pick<
  PolitiquePrime,
  'nom' | 'population' | 'base' | 'tauxCible' | 'typePlafond' | 'plafond' | 'seuilJustification'
> & { montantFixe?: number | null | undefined };

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

type LignePolitique = Awaited<
  ReturnType<PrismaService['db']['bonusPolicy']['findFirstOrThrow']>
> & {
  tiers: {
    scoreMinHundredths: number;
    scoreMaxHundredths: number;
    multiplierThousandths: number;
  }[];
};

/**
 * Ce que le journal consigne d'une politique.
 *
 * Le barème y entre **en entier** : c'est lui qu'une contestation vient
 * relire — « quel multiplicateur s'appliquait à 82 % en mars ? » —, et le
 * reconstituer depuis la version suivante donnerait la mauvaise réponse.
 */
function pourAudit(politique: PolitiquePrime): Valeurs {
  return {
    nom: politique.nom,
    version: politique.version,
    statut: politique.statut,
    base: politique.base,
    montantFixe: politique.montantFixe,
    tauxCible: politique.tauxCible,
    typePlafond: politique.typePlafond,
    plafond: politique.plafond,
    population: {
      departementIds: [...politique.population.departementIds],
      gradeIds: [...politique.population.gradeIds],
      siteIds: [...politique.population.siteIds],
      ancienneteMinMois: politique.population.ancienneteMinMois,
      statuts: [...politique.population.statuts],
    },
    tranches: politique.tranches.map((tranche) => ({ ...tranche })),
  };
}
