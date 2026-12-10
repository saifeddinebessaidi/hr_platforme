import { Injectable } from '@nestjs/common';
import {
  ETAPES_ASSISTANT,
  type ModifierProfilInput,
  type ProfilEntreprise,
  etatAssistant,
  type EtapeAssistant,
  type EtatAssistant,
  type StatutEtape,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Assistant de mise en route (HRP-048).
 *
 * **L'avancement se déduit des données, il ne se stocke pas.** Un drapeau
 * « structure terminée » survivrait à la suppression du dernier département,
 * et l'entreprise se croirait prête. Ce qui est stocké, et seulement cela,
 * c'est ce qu'on ne peut pas déduire : « j'ai relu le profil », « je passe
 * cette étape ».
 */
@Injectable()
export class AssistantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Le profil de l'entreprise, pour l'étape 1.
   *
   * Lu sur la ligne de l'entreprise en portée : l'isolation (`HRP-011`) garantit
   * qu'il n'y en a qu'une à lire.
   */
  async profil(): Promise<ProfilEntreprise> {
    const ligne = await this.prisma.db.tenant.findFirstOrThrow({
      select: { name: true, country: true, defaultTimeZone: true, currency: true },
    });
    return {
      nom: ligne.name,
      pays: ligne.country,
      fuseau: ligne.defaultTimeZone,
      devise: ligne.currency,
    };
  }

  /**
   * Ajuste le profil, et clôt l'étape **par le même geste**.
   *
   * Enregistrer et cocher séparément laisserait l'administrateur devant une
   * étape qu'il vient de faire et qui se dit encore à faire.
   */
  async modifierLeProfil(input: ModifierProfilInput): Promise<ProfilEntreprise> {
    const avant = await this.profil();

    await this.prisma.db.tenant.updateMany({
      where: {},
      data: { name: input.nom, defaultTimeZone: input.fuseau, currency: input.devise },
    });

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.ENTREPRISE,
      action: AUDIT_ACTIONS.MODIFIER,
      before: { ...avant },
      after: { nom: input.nom, fuseau: input.fuseau, devise: input.devise },
      reason: 'assistant de mise en route — profil',
    });

    await this.declarer('profil', 'TERMINEE');
    return this.profil();
  }

  /** L'état complet, déductions faites. */
  async etat(): Promise<EtatAssistant> {
    const [sites, departements, employes, typesConge, reglesConge, grilles, declarations] =
      await Promise.all([
        this.prisma.db.site.count(),
        this.prisma.db.department.count(),
        this.prisma.db.employee.count(),
        this.prisma.db.leaveType.count({ where: { status: 'ACTIVE' } }),
        this.prisma.db.leaveAccrualRule.count(),
        this.prisma.db.evaluationTemplate.count({ where: { status: 'PUBLISHED' } }),
        this.prisma.db.tenantSetupStep.findMany({ select: { step: true, status: true } }),
      ]);

    const faites = new Set<string>();
    // Une structure utilisable exige **les deux** : un site sans département
    // ne permet pas de créer un dossier.
    if (sites > 0 && departements > 0) faites.add('structure');
    if (employes > 0) faites.add('import');
    // Une politique de congés utilisable exige un type **et** une règle
    // d'acquisition : un type sans règle n'ouvre aucun solde (`HRP-058`).
    if (typesConge > 0 && reglesConge > 0) faites.add('conges');
    // Une grille en brouillon ne peut servir à aucune campagne (`HRP-078`).
    if (grilles > 0) faites.add('evaluation');

    const declarees = new Set(
      declarations.filter((ligne) => ligne.status === 'TERMINEE').map((ligne) => ligne.step),
    );
    const passees = new Set(
      declarations.filter((ligne) => ligne.status === 'PASSEE').map((ligne) => ligne.step),
    );

    return etatAssistant({ faites, declarees, passees });
  }

  /**
   * Déclare une étape terminée ou passée.
   *
   * Sans effet sur une étape **déduite** : la marquer terminée à la main
   * reviendrait à se mentir, et la marquer passée reste possible — reporter
   * n'est pas prétendre avoir fait.
   */
  async declarer(etape: EtapeAssistant, statut: StatutEtape): Promise<EtatAssistant> {
    const tenantId = requireTenantId();
    const existante = await this.prisma.db.tenantSetupStep.findFirst({
      where: { step: etape },
      select: { id: true },
    });

    if (existante) {
      await this.prisma.db.tenantSetupStep.update({
        where: { id: existante.id },
        data: { status: statut as never },
      });
    } else {
      await this.prisma.db.tenantSetupStep.create({
        data: { tenantId, step: etape, status: statut as never },
      });
    }

    const etat = await this.etat();

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.ASSISTANT,
      resourceId: etape,
      action: AUDIT_ACTIONS.MODIFIER,
      after: { statut, progression: `${String(etat.terminees)}/${String(etat.total)}` },
    });

    // L'achèvement est un fait de l'entreprise, pas une étape de plus : il se
    // consigne une fois, quand il arrive.
    if (etat.acheve) {
      await this.audit.consigner({
        resourceType: AUDIT_RESOURCES.ASSISTANT,
        action: AUDIT_ACTIONS.TERMINER,
        after: { etapes: ETAPES_ASSISTANT.filter((e) => e.livre).map((e) => e.id) },
        reason: 'assistant de mise en route achevé',
      });
    }

    return etat;
  }
}
