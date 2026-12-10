import {
  MODELE_POSTE_CHOISISSABLE_PAR_STATUT,
  MODELE_POSTE_MODIFIABLE_PAR_STATUT,
  REFUS_MODELE_POSTE,
  delaiMoyenEnCentiemesDeJour,
  delaiRecrutementEnCentiemes,
  motifLectureSeuleModelePoste,
  prochaineVersionModele,
  type CreerModelePosteInput,
  type ExigenceModelePosteFiche,
  type ListerModelesPosteQuery,
  type ModelePosteFiche,
  type ModelePosteLigne,
  type PreRemplissageDemandePoste,
  type StatutModelePoste,
  type UsageModelePoste,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Modèles de fiches de poste versionnés (`HRP-109`, `EXI-POS-02`,
 * `POS-TPL-001`).
 *
 * Cinq décisions portent ce service.
 *
 * **Aucun verrou d'usage, et c'est l'écart revendiqué avec `HRP-075`.** Une
 * grille d'évaluation se fige dès qu'une campagne s'en sert, parce qu'elle
 * *est* l'instrument qui produit la note. Une fiche de poste ne mesure rien :
 * la demande en **copie** le contenu (`CA-1`), rien ne pend sous elle qu'une
 * modification rendrait faux, et le même verrou n'aurait été qu'une
 * contrainte sans objet. Le ticket le dit mot pour mot : « le figer serait
 * une contrainte inutile ».
 *
 * **Ce qui fige est donc la publication, pas l'usage** (`CA-2`). Un brouillon
 * se construit section par section et se corrige librement ; un modèle publié
 * ne se réécrit plus — on en tire une version. C'est l'immuabilité
 * conditionnelle de `HRP-075`, posée sur une autre condition. Et à l'inverse
 * de `HRP-080`, **aucun geste n'est jamais refusé en impasse** : enregistrer
 * sur un modèle publié ne rend pas 409 à l'écran, il propose le seul geste
 * qui a du sens — « nouvelle version ».
 *
 * **Versionner et dupliquer sont deux gestes** (`CA-2`, `CA-3`, `HRP-075`,
 * `HRP-098`). L'un garde la lignée, l'autre en ouvre une neuve ; les
 * confondre ferait de « Chef de projet » la version 7 de « Développeur
 * back-end », et l'historique mentirait.
 *
 * **L'usage se compte, il ne se stocke pas** (`CA-5`, `HRP-075`). Un compteur
 * dérive au premier bug et ne sait pas dire pourquoi il vaut ce qu'il vaut.
 * Il porte sur la **lignée** et non sur la version : « combien de
 * recrutements ce modèle a-t-il servis » est une question de métier, et la
 * découper par version répondrait à une autre.
 *
 * **Le catalogue n'est pas porté par la portée.** `JobTemplate` n'entre pas
 * dans `SCOPED_MODELS`, comme `EvaluationTemplate` : il n'est rattaché à
 * aucun dossier, et une portée d'équipe n'aurait su quoi en faire. C'est la
 * permission qui tient l'accès (`HRP-089`, même partage).
 */
@Injectable()
export class ModelesPosteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /**
   * Le catalogue (`CA-2`, `CA-7`).
   *
   * **La dernière version de chaque lignée par défaut** : montrer les sept
   * versions d'un modèle dans un choix de création reviendrait à demander
   * laquelle est la bonne. Les précédentes restent consultables — c'est ce
   * que `CA-2` demande —, derrière `toutesVersions`.
   */
  async lister(
    filtres: ListerModelesPosteQuery,
    peutConfigurer: boolean,
  ): Promise<ModelePosteLigne[]> {
    const lignes = await this.prisma.db.jobTemplate.findMany({
      where: { ...(filtres.statut === undefined ? {} : { status: filtres.statut }) },
      orderBy: [{ createdAt: 'desc' }],
      select: { ...SELECTION_LIGNE, _count: { select: { skills: true } } },
    });

    const retenues = filtres.toutesVersions === true ? lignes : dernieresVersions(lignes);
    const usages = await this.usagesDesLignees(retenues.map(ligneeDe));

    return retenues.map((ligne) => ({
      ...entete(ligne, peutConfigurer),
      usage: usages.get(ligneeDe(ligne)) ?? USAGE_VIDE,
      competencesCount: ligne._count.skills,
    }));
  }

  /** Un modèle, avec ses exigences et son usage. */
  async lire(id: string, peutConfigurer: boolean): Promise<ModelePosteFiche> {
    const ligne = await this.exiger(id);
    const usages = await this.usagesDesLignees([ligneeDe(ligne)]);

    return {
      ...entete(ligne, peutConfigurer),
      missions: ligne.missions,
      competences: exigencesDe(ligne.skills),
      usage: usages.get(ligneeDe(ligne)) ?? USAGE_VIDE,
    };
  }

  /**
   * Toutes les versions d'une lignée, la plus récente en tête (`CA-2`).
   *
   * « Les versions précédentes restent consultables » n'est pas un effet de
   * bord du fait qu'on ne les supprime pas : c'est un endpoint, sans quoi
   * personne ne saurait par où les atteindre.
   */
  async lignee(id: string, peutConfigurer: boolean): Promise<ModelePosteLigne[]> {
    const source = await this.exiger(id);
    const racine = ligneeDe(source);

    const lignes = await this.prisma.db.jobTemplate.findMany({
      where: { OR: [{ id: racine }, { parentId: racine }] },
      orderBy: { version: 'desc' },
      select: { ...SELECTION_LIGNE, _count: { select: { skills: true } } },
    });

    const usages = await this.usagesDesLignees([racine]);
    return lignes.map((ligne) => ({
      ...entete(ligne, peutConfigurer),
      usage: usages.get(racine) ?? USAGE_VIDE,
      competencesCount: ligne._count.skills,
    }));
  }

  /**
   * Le contenu d'un modèle, **dans la forme du formulaire de demande**
   * (`CA-1`, `HRP-107`).
   *
   * Promesse de `HRP-077` tenue une sixième fois : ce que le serveur rend ici
   * *est* ce que l'écran affiche, si bien qu'il n'existe aucune traduction
   * intermédiaire où un champ se perd.
   *
   * **Un modèle qui ne se choisit plus ne se pré-remplit pas** (`CA-4`) : le
   * refus est opposé ici et non seulement masqué à la liste, l'écran n'étant
   * pas le seul chemin d'appel.
   */
  async preRemplissage(id: string): Promise<PreRemplissageDemandePoste> {
    const modele = await this.exigerChoisissable(id);

    return {
      modeleId: modele.id,
      modeleVersion: modele.version,
      intitule: modele.title,
      missions: modele.missions,
      experienceMinAnnees: modele.minExperienceYears,
      competences: exigencesDe(modele.skills),
    };
  }

  /**
   * Le contenu copiable d'un modèle, **à l'usage du service des demandes**.
   *
   * Exposé plutôt que refait : `PostesService` ne lit pas la table des
   * modèles lui-même, sans quoi « qu'est-ce qu'un modèle choisissable ? »
   * aurait eu deux réponses, et c'est la plus indulgente qu'on aurait
   * appliquée au moment d'écrire (`HRP-098`, même refus du second chemin).
   */
  async contenuCopiable(id: string): Promise<{
    modeleId: string;
    version: number;
    intitule: string;
    missions: string | null;
    experienceMinAnnees: number | null;
    competences: {
      competenceId: string;
      exigence: ExigenceModelePosteFiche['exigence'];
      niveauMin: number;
    }[];
  }> {
    const modele = await this.exigerChoisissable(id);

    return {
      modeleId: modele.id,
      version: modele.version,
      intitule: modele.title,
      missions: modele.missions,
      experienceMinAnnees: modele.minExperienceYears,
      competences: modele.skills.map((exigence) => ({
        competenceId: exigence.skillId,
        exigence: exigence.requirement as ExigenceModelePosteFiche['exigence'],
        niveauMin: exigence.minLevel,
      })),
    };
  }

  // -------------------------------------------------------------------------
  // Écriture
  // -------------------------------------------------------------------------

  /** Ouvre une lignée. Le modèle naît en brouillon, comme une grille (`HRP-075`). */
  async creer(input: CreerModelePosteInput, acteurId: string | null): Promise<ModelePosteFiche> {
    await this.verifierLesCompetences(input);

    const cree = await this.prisma.db.$transaction(async (tx) => {
      const modele = await tx.jobTemplate.create({
        data: {
          tenantId: requireTenantId(),
          title: input.intitule,
          missions: input.missions ?? null,
          minExperienceYears: input.experienceMinAnnees ?? null,
          gradeId: input.gradeId ?? null,
          version: 1,
          parentId: null,
          skills: { create: lignesExigences(input) },
        },
        select: { id: true, title: true, version: true },
      });

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.MODELE_POSTE,
          resourceId: modele.id,
          actorUserId: acteurId,
          before: null,
          after: { intitule: modele.title, version: 1, statut: 'BROUILLON' },
        },
        tx,
      );

      return modele;
    });

    return this.lire(cree.id, true);
  }

  /**
   * Réécrit un **brouillon** en entier, exigences comprises (`CA-2`).
   *
   * Jamais un delta (`HRP-024`, `HRP-098`, `HRP-106`, même engagement) :
   * l'absence d'une compétence aurait été ambiguë — « retirée » ou « pas
   * touchée » — et c'est la lecture indulgente qu'on aurait retenue.
   */
  async modifier(
    id: string,
    input: CreerModelePosteInput,
    acteurId: string | null,
  ): Promise<ModelePosteFiche> {
    const avant = await this.exiger(id);
    this.refuserSiFige(avant.status);
    await this.verifierLesCompetences(input);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.jobTemplate.update({
        where: { id },
        data: {
          title: input.intitule,
          missions: input.missions ?? null,
          minExperienceYears: input.experienceMinAnnees ?? null,
          gradeId: input.gradeId ?? null,
        },
      });

      await tx.jobTemplateSkill.deleteMany({ where: { templateId: id } });
      await tx.jobTemplateSkill.createMany({
        data: lignesExigences(input).map((exigence) => ({ ...exigence, templateId: id })),
      });

      // L'audit ne consigne que **ce qui a changé**, et rien quand rien n'a
      // changé (`HRP-039`, `HRP-082`) : une ligne « modifié » sans différence
      // ferait croire à un geste qui n'a pas eu lieu.
      const apres = {
        intitule: input.intitule,
        experienceMinAnnees: input.experienceMinAnnees ?? null,
      };
      const anterieur = { intitule: avant.title, experienceMinAnnees: avant.minExperienceYears };
      if (JSON.stringify(anterieur) !== JSON.stringify(apres)) {
        await this.audit.consigner(
          {
            action: AUDIT_ACTIONS.MODIFIER,
            resourceType: AUDIT_RESOURCES.MODELE_POSTE,
            resourceId: id,
            actorUserId: acteurId,
            before: anterieur,
            after: apres,
          },
          tx,
        );
      }
    });

    return this.lire(id, true);
  }

  /** Publie un brouillon : il devient choisissable par une demande (`CA-4`). */
  async publier(id: string, acteurId: string | null): Promise<ModelePosteFiche> {
    const avant = await this.exiger(id);
    if (avant.status !== 'BROUILLON') {
      throw ApiException.conflict(REFUS_MODELE_POSTE.MODELE_FIGE, [
        { field: 'statut', rule: REFUS_MODELE_POSTE.MODELE_FIGE, params: { statut: avant.status } },
      ]);
    }

    /*
     * **Publier une fiche vide ne décrit rien**, et c'est le seul contrôle
     * que la publication ajoute — l'équivalent minimal du total à 100 % de
     * `HRP-076`, qui l'exigeait à la publication et non à l'enregistrement
     * pour la même raison : une fiche se rédige section par section.
     *
     * « Vide » est volontairement **large** : ni missions ni compétences. Une
     * fiche sans missions mais avec cinq compétences décrit déjà des
     * attentes, et exiger les deux aurait fait inventer un paragraphe.
     */
    if ((avant.missions ?? '').trim() === '' && avant.skills.length === 0) {
      throw ApiException.validation([{ field: 'missions', rule: REFUS_MODELE_POSTE.MODELE_VIDE }]);
    }

    return this.changerStatut(id, 'PUBLIE', AUDIT_ACTIONS.MODIFIER, acteurId);
  }

  /**
   * Archive un modèle (`CA-4`) : il ne se propose plus, **et rien ne
   * disparaît**.
   *
   * Autorisé quel que soit l'usage — retirer une fiche du catalogue ne
   * réécrit aucune demande passée, puisqu'elles ont copié ; l'interdire
   * enfermerait l'entreprise dans son premier catalogue (`HRP-075`, même
   * arbitrage).
   */
  async archiver(id: string, acteurId: string | null): Promise<ModelePosteFiche> {
    await this.exiger(id);
    return this.changerStatut(id, 'ARCHIVE', AUDIT_ACTIONS.ARCHIVER, acteurId);
  }

  /**
   * Nouvelle version d'une lignée (`CA-2`).
   *
   * La copie est **indépendante** : les demandes déjà nées restent telles
   * qu'elles sont, et rien de ce qu'on écrira dans la nouvelle version ne les
   * touche — elles avaient copié (`CA-1`).
   *
   * Le rang suit la **lignée** et non le modèle d'origine : versionner la v3
   * donne la v4, jamais une seconde v2. Il se calcule **dans la transaction**
   * qui écrit, et l'index unique `(entreprise, lignée, version)` tranche :
   * deux versionnements simultanés ne produisent pas deux v4 (`HRP-067`,
   * même arbitrage).
   *
   * **Une version naît en brouillon.** On versionne pour corriger ; rendre la
   * copie publiée d'emblée aurait mis en service un texte que personne n'a
   * encore relu, et aurait surtout retiré le seul état où on peut l'écrire.
   */
  async nouvelleVersion(id: string, acteurId: string | null): Promise<ModelePosteFiche> {
    const source = await this.exiger(id);
    const racine = ligneeDe(source);

    const cree = await this.prisma.db.$transaction(async (tx) => {
      const dernier = await tx.jobTemplate.aggregate({
        where: { OR: [{ id: racine }, { parentId: racine }] },
        _max: { version: true },
      });

      const version = prochaineVersionModele(dernier._max.version ?? source.version);
      const copie = await tx.jobTemplate.create({
        data: {
          ...copieDe(source),
          title: source.title,
          version,
          parentId: racine,
          skills: { create: source.skills.map(copieExigence) },
        },
        select: { id: true, version: true },
      });

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.VERSIONNER,
          resourceType: AUDIT_RESOURCES.MODELE_POSTE,
          resourceId: copie.id,
          actorUserId: acteurId,
          before: { id: source.id, version: source.version },
          after: { id: copie.id, version: copie.version, ligneeId: racine },
        },
        tx,
      );

      return copie;
    });

    return this.lire(cree.id, true);
  }

  /**
   * Duplique un modèle dans une **lignée neuve** (`CA-3`).
   *
   * À distinguer de `nouvelleVersion` : on part d'une fiche existante pour en
   * écrire une autre, pas pour faire évoluer la même. La copie est
   * indépendante et modifiable — elle naît en brouillon, et c'est tout
   * l'intérêt du geste (`HRP-098`, même distinction entre dupliquer et
   * versionner un rôle).
   */
  async dupliquer(
    id: string,
    intitule: string,
    acteurId: string | null,
  ): Promise<ModelePosteFiche> {
    const source = await this.exiger(id);

    const cree = await this.prisma.db.$transaction(async (tx) => {
      const copie = await tx.jobTemplate.create({
        data: {
          ...copieDe(source),
          title: intitule,
          version: 1,
          parentId: null,
          skills: { create: source.skills.map(copieExigence) },
        },
        select: { id: true },
      });

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.DUPLIQUER,
          resourceType: AUDIT_RESOURCES.MODELE_POSTE,
          resourceId: copie.id,
          actorUserId: acteurId,
          before: { id: source.id, intitule: source.title },
          after: { id: copie.id, intitule },
        },
        tx,
      );

      return copie;
    });

    return this.lire(cree.id, true);
  }

  // -------------------------------------------------------------------------
  // CA-5 — l'usage, compté et jamais stocké
  // -------------------------------------------------------------------------

  /**
   * Combien de demandes chaque lignée a produites, et leur délai moyen.
   *
   * **Une requête pour toute la liste** et non une par ligne : le catalogue
   * s'affiche d'un trait, et un `count` par modèle aurait été le N+1 que
   * `HRP-053` compte plutôt qu'il ne raisonne.
   *
   * Le délai se calcule en **fonction pure, en centièmes de jour entiers**
   * (`HRP-092`, même unité et même raison) : `AVG` rend un `double
   * precision`, et aucun flottant n'entre dans un chiffre que quelqu'un
   * recomptera (ADR 0001, `HRP-083`).
   */
  private async usagesDesLignees(
    lignees: readonly string[],
  ): Promise<Map<string, UsageModelePoste>> {
    const parLignee = new Map<string, UsageModelePoste>();
    const cles = [...new Set(lignees)];
    if (cles.length === 0) return parLignee;

    const demandes = await this.prisma.db.jobRequest.findMany({
      where: {
        sourceTemplate: { OR: [{ id: { in: cles } }, { parentId: { in: cles } }] },
      },
      select: {
        status: true,
        submittedAt: true,
        closedAt: true,
        sourceTemplate: { select: { id: true, parentId: true } },
      },
    });

    const delais = new Map<string, number[]>();
    for (const demande of demandes) {
      const racine = demande.sourceTemplate?.parentId ?? demande.sourceTemplate?.id;
      if (racine === undefined) continue;

      const usage = parLignee.get(racine) ?? { ...USAGE_VIDE };
      usage.demandesCount += 1;

      // **Seules les pourvues comptent dans le délai.** Une demande close
      // sans recrutement est un abandon, et l'inclure mesurerait le temps
      // qu'il a fallu pour renoncer (`HRP-092`, « rendues » et non
      // « finalisées », même soin).
      if (demande.status === 'POURVUE') {
        const delai = delaiRecrutementEnCentiemes(demande.submittedAt, demande.closedAt);
        if (delai !== null) {
          usage.pourvuesCount += 1;
          delais.set(racine, [...(delais.get(racine) ?? []), delai]);
        }
      }

      parLignee.set(racine, usage);
    }

    for (const [racine, usage] of parLignee) {
      usage.delaiMoyenCentiemesDeJour = delaiMoyenEnCentiemesDeJour(delais.get(racine) ?? []);
    }

    return parLignee;
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /** Le modèle, ou **404** : hors de l'entreprise, il n'existe pas (`HRP-011`). */
  private async exiger(id: string) {
    const modele = await this.prisma.db.jobTemplate.findUnique({
      where: { id },
      select: SELECTION_FICHE,
    });
    if (!modele) throw ApiException.notFound('modele_fiche_poste');
    return modele;
  }

  /** Le modèle, s'il se propose encore à une demande (`CA-4`). */
  private async exigerChoisissable(id: string) {
    const modele = await this.exiger(id);
    if (!MODELE_POSTE_CHOISISSABLE_PAR_STATUT[modele.status as StatutModelePoste]) {
      // **409 et non 422** (`HRP-075`, `HRP-106`, même partage) : la saisie
      // n'est pas en cause, c'est la situation qui s'y oppose.
      throw ApiException.conflict(REFUS_MODELE_POSTE.MODELE_INDISPONIBLE, [
        {
          field: 'modeleId',
          rule: REFUS_MODELE_POSTE.MODELE_INDISPONIBLE,
          params: { statut: modele.status },
        },
      ]);
    }
    return modele;
  }

  private refuserSiFige(statut: string): void {
    if (MODELE_POSTE_MODIFIABLE_PAR_STATUT[statut as StatutModelePoste]) return;

    /*
     * Le refus **dit quoi faire à la place** (`HRP-079`, `HRP-082`) : « ce
     * modèle est publié » sans un mot laisserait chercher un droit manquant,
     * là où il suffit d'un geste — `POST /:id/versions`.
     */
    throw ApiException.conflict(REFUS_MODELE_POSTE.MODELE_FIGE, [
      { field: 'statut', rule: REFUS_MODELE_POSTE.MODELE_FIGE, params: { statut } },
    ]);
  }

  private async changerStatut(
    id: string,
    statut: StatutModelePoste,
    action: string,
    acteurId: string | null,
  ): Promise<ModelePosteFiche> {
    const avant = await this.exiger(id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.jobTemplate.update({ where: { id }, data: { status: statut } });
      await this.audit.consigner(
        {
          action,
          resourceType: AUDIT_RESOURCES.MODELE_POSTE,
          resourceId: id,
          actorUserId: acteurId,
          before: { statut: avant.status },
          after: { statut },
        },
        tx,
      );
    });

    return this.lire(id, true);
  }

  /**
   * Les compétences citées existent-elles, et sont-elles vivantes (`CA-6`) ?
   *
   * **Par le client filtré** : une compétence d'une autre entreprise n'existe
   * pas (`HRP-011`), et la vérifier ainsi évite d'écrire un `tenant_id` à la
   * main — ce que la convention interdit (`HRP-067`, même arbitrage).
   *
   * Une compétence **archivée est refusée à la saisie** et non filtrée en
   * silence : saisir une attente sur un vocabulaire qu'on a retiré est une
   * erreur qu'il vaut mieux dire tout de suite. Elle reste **affichée** sur
   * les fiches existantes, marquée — filtrer réécrirait le passé.
   */
  private async verifierLesCompetences(input: CreerModelePosteInput): Promise<void> {
    const vues = new Set<string>();
    for (const exigence of input.competences) {
      if (vues.has(exigence.competenceId)) {
        throw ApiException.validation([
          { field: 'competences', rule: REFUS_MODELE_POSTE.COMPETENCE_EN_DOUBLE },
        ]);
      }
      vues.add(exigence.competenceId);
    }
    if (vues.size === 0) return;

    /*
     * Le niveau se lit sur **l'échelle de l'entreprise** (`HRP-105`), que le
     * schéma ne connaît pas : il borne à 10 pour tout le monde. Sans ce
     * contrôle, `hrp_competence_modele_poste_coherente` était le premier à
     * refuser un niveau 5 sur une échelle à 4 — en 500, sans dire lequel.
     */
    const entreprise = await this.prisma.db.tenant.findFirst({
      where: { id: requireTenantId() },
      select: { skillLevelMax: true },
    });
    const maximum = entreprise?.skillLevelMax;
    if (maximum !== undefined && input.competences.some((e) => e.niveauMin > maximum)) {
      throw ApiException.validation([
        {
          field: 'competences',
          rule: REFUS_MODELE_POSTE.NIVEAU_HORS_ECHELLE,
          params: { maximum },
        },
      ]);
    }

    const connues = await this.prisma.db.skill.findMany({
      where: { id: { in: [...vues] }, status: 'ACTIVE' },
      select: { id: true },
    });

    if (connues.length !== vues.size) {
      const trouvees = new Set(connues.map((competence) => competence.id));
      const manquantes = [...vues].filter((id) => !trouvees.has(id));
      throw ApiException.validation([
        {
          field: 'competences',
          rule: REFUS_MODELE_POSTE.COMPETENCE_INCONNUE,
          // Les identifiants en **une chaîne** : les paramètres d'un refus
          // sont des valeurs scalaires, et l'écran les nomme à partir de la
          // liste qu'il affiche déjà.
          params: { competences: manquantes.join(', ') },
        },
      ]);
    }
  }
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

const USAGE_VIDE: UsageModelePoste = {
  demandesCount: 0,
  pourvuesCount: 0,
  delaiMoyenCentiemesDeJour: null,
};

const SELECTION_LIGNE = {
  id: true,
  title: true,
  status: true,
  version: true,
  parentId: true,
  minExperienceYears: true,
  createdAt: true,
  updatedAt: true,
  grade: { select: { id: true, name: true } },
} as const;

const SELECTION_FICHE = {
  ...SELECTION_LIGNE,
  missions: true,
  gradeId: true,
  skills: {
    orderBy: { createdAt: 'asc' },
    select: {
      skillId: true,
      requirement: true,
      minLevel: true,
      skill: { select: { label: true, status: true } },
    },
  },
} as const;

interface EnteteModele {
  id: string;
  title: string;
  status: string;
  version: number;
  parentId: string | null;
  minExperienceYears: number | null;
  createdAt: Date;
  updatedAt: Date;
  grade: { id: string; name: string } | null;
}

/** La racine de la lignée : le modèle lui-même s'il est la première version. */
function ligneeDe(ligne: { id: string; parentId: string | null }): string {
  return ligne.parentId ?? ligne.id;
}

function entete(
  ligne: EnteteModele,
  peutConfigurer: boolean,
): Omit<ModelePosteFiche, 'competences' | 'missions' | 'usage'> {
  const statut = ligne.status as StatutModelePoste;

  return {
    id: ligne.id,
    intitule: ligne.title,
    experienceMinAnnees: ligne.minExperienceYears,
    grade: ligne.grade === null ? null : { id: ligne.grade.id, libelle: ligne.grade.name },
    statut,
    version: ligne.version,
    ligneeId: ligneeDe(ligne),
    // `CA-7` — **calculé au serveur** : une règle rejouée à l'écran serait la
    // première lue et la seconde à décider (`HRP-069`, `HRP-070`).
    modifiable: peutConfigurer && MODELE_POSTE_MODIFIABLE_PAR_STATUT[statut],
    motifLectureSeule: motifLectureSeuleModelePoste(statut, peutConfigurer),
    creeLe: ligne.createdAt.toISOString(),
    majLe: ligne.updatedAt.toISOString(),
  };
}

function exigencesDe(
  lignes: readonly {
    skillId: string;
    requirement: string;
    minLevel: number;
    skill: { label: string; status: string };
  }[],
): ExigenceModelePosteFiche[] {
  return lignes.map((exigence) => ({
    competenceId: exigence.skillId,
    libelle: exigence.skill.label,
    exigence: exigence.requirement as ExigenceModelePosteFiche['exigence'],
    niveauMin: exigence.minLevel,
    competenceArchivee: exigence.skill.status !== 'ACTIVE',
  }));
}

/** Les champs que la copie reprend — la lignée et le rang se décident ailleurs. */
function copieDe(source: {
  missions: string | null;
  minExperienceYears: number | null;
  gradeId: string | null;
}) {
  return {
    tenantId: requireTenantId(),
    missions: source.missions,
    minExperienceYears: source.minExperienceYears,
    gradeId: source.gradeId,
    // Une copie naît **en brouillon** : on copie pour écrire.
    status: 'BROUILLON' as const,
  };
}

function copieExigence(exigence: { skillId: string; requirement: string; minLevel: number }) {
  return {
    tenantId: requireTenantId(),
    skillId: exigence.skillId,
    requirement: exigence.requirement as 'REQUISE' | 'SOUHAITEE',
    minLevel: exigence.minLevel,
  };
}

function lignesExigences(input: CreerModelePosteInput) {
  return input.competences.map((exigence) => ({
    tenantId: requireTenantId(),
    skillId: exigence.competenceId,
    requirement: exigence.exigence,
    minLevel: exigence.niveauMin,
  }));
}

/**
 * La dernière version de chaque lignée.
 *
 * **En mémoire et non en SQL** : un `DISTINCT ON` aurait demandé du SQL brut,
 * qui traverse l'isolation par entreprise (`HRP-050`, `HRP-099`) et oblige à
 * reposer le `tenant_id` à la main ; le catalogue d'une entreprise se compte
 * en dizaines de lignes, pas en milliers.
 */
function dernieresVersions<T extends { id: string; parentId: string | null; version: number }>(
  lignes: readonly T[],
): T[] {
  const parLignee = new Map<string, T>();
  for (const ligne of lignes) {
    const racine = ligneeDe(ligne);
    const connue = parLignee.get(racine);
    if (connue === undefined || ligne.version > connue.version) parLignee.set(racine, ligne);
  }
  return [...parLignee.values()];
}
