import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  PERMISSIONS,
  actionDeveloppementSchema,
  avancementActionSchema,
  brouillonEvaluationSchema,
  entretienSchema,
  fileEvaluationsQuerySchema,
  idModeleSchema,
  noteComplementaireSchema,
  reouvertureSchema,
  soumettreEvaluationSchema,
} from '@hrp/shared';
import type {
  ActionDeveloppementInput,
  AvancementActionInput,
  BrouillonEvaluationInput,
  DetailEvaluation,
  EntretienInput,
  EntretienLu,
  EvaluationArretee,
  FicheEvaluation,
  FileEvaluations,
  FileEvaluationsQuery,
  NoteComplementaireInput,
  ReouvertureInput,
  ScoreEvaluation,
  SoumettreEvaluationInput,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { EntretienService } from './entretien.service';
import { exigerMonDossier } from '../moi/mon-dossier';
import { PrismaService } from '../prisma/prisma.service';
import { DetailEvaluationService } from './detail.service';
import { EvaluationService } from './evaluation.service';
import { FinalisationService } from './finalisation.service';
import {
  ReouvertureService,
  type ApercuReouverture,
  type EvaluationRouverte,
} from './reouverture.service';
import { SaisieEvaluationService } from './saisie.service';
import { ScoreService } from './score.service';

/**
 * Écran `PERF-TEAM-001` — les évaluations à réaliser (HRP-081, `EXI-PER-03`).
 *
 * **La route déclare `performance.evaluation.saisir`**, et non `consulter`
 * que tout le monde détient par le rôle Employé implicite. Trois choses d'un
 * coup, comme le calendrier d'équipe de `HRP-065` : elle désigne la
 * **population** — être évaluateur, c'est précisément ce que `saisir`
 * nomme —, elle rend l'entrée de menu honnête, « masquer n'est jamais
 * protéger » exigeant que l'URL d'une entrée cachée réponde **403**
 * (`HRP-031`), et elle laisse `consulter` à la vue de l'évalué
 * (`RG-EVA-08`, `HRP-086`), qui est un autre écran.
 *
 * **Aucun paramètre ne désigne la population.** L'évaluateur vient de la
 * session ; la spécification prévoyait `?role=evaluateur`, qui n'existe pas
 * ici — un sélecteur de population côté client est un drapeau qu'on inverse
 * un jour (`HRP-047`, `HRP-057`), et le schéma `.strict()` le refuse plutôt
 * que de l'ignorer (`HRP-072`).
 */
@Controller('performance/evaluations')
export class EvaluationController {
  constructor(
    private readonly evaluations: EvaluationService,
    private readonly saisie: SaisieEvaluationService,
    private readonly finalisation: FinalisationService,
    private readonly reouverture: ReouvertureService,
    private readonly scores: ScoreService,
    private readonly detail: DetailEvaluationService,
    private readonly entretiens: EntretienService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)
  async file(
    @Req() requete: Request,
    @Query(zodPipe(fileEvaluationsQuerySchema)) query: FileEvaluationsQuery,
  ): Promise<FileEvaluations> {
    return this.evaluations.file(await this.monDossier(requete), query.campagneId);
  }

  /**
   * L'évaluation complète — écran `PERF-REV-001` (`HRP-082`).
   *
   * `CA-4` — une évaluation qui n'est pas la mienne n'existe pas : **404**.
   *
   * **Un appel, pas cinq** (`HRP-069`) : l'évalué, la campagne, la grille, la
   * saisie en cours et le score arrivent ensemble. Un formulaire qui se
   * construit par morceaux se remplit avant d'être complet, et la première
   * note partirait dans le vide.
   */
  @Get(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)
  async lire(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<FicheEvaluation> {
    return this.saisie.fiche(await this.monDossier(requete), id);
  }

  /**
   * Enregistre un brouillon (`CA-2`, `CA-7`, `CA-8`).
   *
   * `PATCH` et non `PUT` : l'enregistrement automatique part aussi à la
   * **perte de focus d'un champ**, et n'envoie alors que ce champ. Les
   * réponses se **fusionnent** (`HRP-039`, même règle) — exiger le
   * formulaire entier aurait fait d'une sauvegarde partielle un effacement.
   */
  @Patch(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)
  async enregistrer(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(brouillonEvaluationSchema)) corps: BrouillonEvaluationInput,
  ): Promise<FicheEvaluation> {
    return this.saisie.enregistrer(await this.monDossier(requete), id, corps);
  }

  /**
   * Soumet l'évaluation (`CA-3`, `CA-4`, `CA-6`).
   *
   * Geste **explicite** et distinct de l'enregistrement : il rend
   * l'évaluation visible des RH et en arrête la saisie. Il porte la version
   * lui aussi — soumettre ce qu'on n'a pas sous les yeux est exactement ce
   * que `CA-8` cherche à empêcher.
   */
  @Post(':id/soumettre')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)
  async soumettre(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(soumettreEvaluationSchema)) corps: SoumettreEvaluationInput,
  ): Promise<FicheEvaluation> {
    return this.saisie.soumettre(await this.monDossier(requete), id, corps.version);
  }

  /**
   * Ajoute une note complémentaire (`HRP-088`, `CA-2`, `CA-6`, `RG-EVA-07`).
   *
   * **La même permission que la saisie, et c'est voulu** : `saisir` nomme la
   * population des évaluateurs (`HRP-081`), et le successeur en fait partie
   * — c'est son évaluation qu'il aurait rédigée s'il était arrivé plus tôt.
   * Une permission de plus aurait demandé une décision de matrice pour un
   * droit qui n'est qu'une conséquence du rattachement (`HRP-086` en a
   * ajouté une, elle, parce que finaliser est un geste d'un **autre**
   * métier).
   *
   * **Aucune version** (`HRP-082`, `CA-8`) : une note ne remplace rien, deux
   * notes simultanées sont deux notes.
   *
   * La réponse est **la fiche entière** et non la seule note : l'écran
   * l'affiche avec les autres, et rendre la note seule aurait obligé le
   * navigateur à recomposer la chronologie qu'il vient de recevoir.
   */
  @Post(':id/notes')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)
  async annoter(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(noteComplementaireSchema)) corps: NoteComplementaireInput,
  ): Promise<FicheEvaluation> {
    return this.saisie.annoter(await this.monDossier(requete), id, corps.contenu);
  }

  /**
   * Finalise l'évaluation (`HRP-086`, `CA-1`, `CA-3`, `RG-EVA-06`).
   *
   * **Une permission à elle, et ni la session ni la relation** : la route
   * déclare `performance.evaluation.finaliser`, que seul le responsable RH
   * détient. Les autres routes de ce contrôleur résolvent l'évaluateur
   * depuis la session (`HRP-081`) ; ici ce serait faux — les RH ne sont dans
   * la relation d'aucune évaluation, et les y faire entrer aurait créé une
   * seconde définition de « qui évalue » (`RG-EVA-01`).
   *
   * **Aucun corps** : il n'y a rien à dire pour finaliser. Le motif, lui,
   * est exigé à la **réouverture** (`HRP-087`), parce que c'est elle qui
   * défait une décision prise.
   */
  @Post(':id/finaliser')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_FINALISER)
  async finaliser(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<EvaluationArretee> {
    return this.finalisation.finaliser(id);
  }

  /**
   * Ce qu'une réouverture défait, et les cycles déjà passés (`HRP-087`,
   * `CA-5`, `CA-7`).
   *
   * **La route déclare `rouvrir` et non `consulter`.** L'historique des
   * corrections est l'instrument d'une contestation, et la population qui en
   * décide est exactement celle qui rouvre — même raison qu'au calendrier
   * d'équipe de `HRP-065`, dont la route déclare `valider`. `consulter`, que
   * tout le monde détient par le rôle Employé implicite, aurait ouvert à
   * chacun les motifs de correction de toute l'entreprise.
   *
   * **Un appel, pas deux** : l'impact et l'historique se lisent ensemble
   * parce qu'ils se décident ensemble.
   */
  @Get(':id/reouverture')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_ROUVRIR)
  async apercuReouverture(
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<ApercuReouverture> {
    return this.reouverture.apercu(id);
  }

  /**
   * Rouvre l'évaluation (`HRP-087`, `RG-EVA-06`, `CA-EVA-04`).
   *
   * **La seule exception au verrou de `HRP-086`**, et la seule porte que la
   * base laisse ouverte sur une évaluation arrêtée. Elle est réservée aux RH
   * par `performance.evaluation.rouvrir` : le manager rédige et rend sa
   * copie, il ne défait pas la décision qui l'a arrêtée — même partage que
   * `valider` et `annuler` sur une demande de congé (`HRP-062`).
   *
   * **Un corps, à l'inverse de `finaliser`** : finaliser est le geste
   * ordinaire d'une clôture, rouvrir défait une décision déjà notifiée. Le
   * motif n'y est donc pas une formalité, c'est le geste lui-même.
   *
   * **`HRP-089` n'ajoute pas `POST /:id/renvoyer`** (écart assumé) : renvoyer
   * au manager **est** le pas en arrière `SOUMISE → BROUILLON` que cette
   * route pose déjà, et deux endpoints pour une transition auraient été deux
   * chemins d'écriture pour un seul fait (`HRP-073`, même arbitrage sur
   * `/moi/documents`). Le nom se lit sur le statut de départ et revient dans
   * `geste` : c'est lui qui décide du verbe au journal et de la notification.
   */
  @Post(':id/rouvrir')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_ROUVRIR)
  async rouvrir(
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(reouvertureSchema)) corps: ReouvertureInput,
  ): Promise<EvaluationRouverte> {
    return this.reouverture.rouvrir(id, corps.motif, corps.confirmeImpact === true);
  }

  /**
   * Le détail d'une évaluation, vue RH — écran `PERF-REV-002` (`HRP-089`).
   *
   * **Une quatrième permission** (`performance.evaluation.superviser`), parce
   * que c'est une **autre population** : celle qui relit, et qui n'a de
   * relation avec aucune évaluation. `consulter` que tout le monde détient
   * aurait ouvert à chacun la notation de toute l'entreprise ; `saisir`
   * désigne les évaluateurs (`HRP-081`) ; `finaliser` et `rouvrir` sont des
   * décisions, et un auditeur peut avoir à relire sans jamais décider.
   *
   * **`CA-5` est tenu ailleurs, et c'est assumé** : le manager voit son
   * évaluation en lecture seule sur `PERF-REV-001`, dont `HRP-082` a déjà
   * fermé la saisie à la soumission et à qui `HRP-089` ajoute le nom de
   * l'évaluateur (`RG-EVA-09`). Lui ouvrir cet écran-ci lui montrerait la
   * **distribution de sa propre notation** (`CA-2`) — l'instrument qui le
   * mesure, et c'est une autre décision.
   *
   * **Un appel, pas quatre** (`HRP-069`) : la copie, le score, la
   * distribution, l'historique et les actions arrivent ensemble, parce qu'on
   * les lit ensemble pour décider.
   */
  @Get(':id/detail')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER)
  async lireDetail(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<DetailEvaluation> {
    return this.detail.lire(id);
  }

  /**
   * Le score et son détail (`HRP-083`, `CA-2`, `CA-3`).
   *
   * **Recalculé à la lecture, et rien n'est écrit.** Un `GET` qui
   * enregistrerait figerait un score provisoire au premier coup d'œil et
   * daterait le calcul d'une consultation. Le même endpoint sert donc trois
   * usages qui sont une seule question — l'aperçu en direct de la saisie
   * (`HRP-082`, `CA-1`), la consultation du détail, et le recalcul d'une
   * évaluation ancienne —, là où trois chemins auraient fini par ne plus
   * rendre le même chiffre.
   */
  @Get(':id/score')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)
  async score(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<ScoreEvaluation> {
    return this.scores.lire(await this.monDossier(requete), id);
  }

  /**
   * L'évaluateur vient de la **session**, résolu par le helper partagé
   * (`mon-dossier.ts`) : une résolution privée de plus aurait prolongé
   * exactement le problème que `HRP-068` décrivait.
   */
  // -------------------------------------------------------------------------
  // Entretien et plan de développement — HRP-091, `PERF-MTG-001`
  // -------------------------------------------------------------------------

  /**
   * L'entretien d'une évaluation (`CA-1`, `CA-2`, `CA-5`).
   *
   * **`performance.entretien.consulter`, que tout le monde détient** : c'est
   * la **relation** qui dit de quel entretien on parle (`verdictEntretien`),
   * et un tiers reçoit **404** — l'évaluation d'autrui n'est pas lue
   * (`HRP-081`, `HRP-090`). Le droit d'y écrire voyage dans la réponse
   * (`peutSaisir`), calculé par le serveur : le rejouer à l'écran en aurait
   * fait la première règle lue et la seconde à décider (`HRP-069`).
   */
  @Get(':id/entretien')
  @RequierePermission(PERMISSIONS.PERFORMANCE_ENTRETIEN_CONSULTER)
  async lireEntretien(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<EntretienLu> {
    return this.entretiens.lire(id, await this.monDossier(requete));
  }

  /**
   * Consigne l'entretien (`CA-1`, `CA-7`).
   *
   * **Un `PUT`** : un seul entretien par évaluation, deux champs saisis au
   * même moment, et une fusion partielle n'aurait servi qu'à rendre possible
   * une date enregistrée sans ses notes.
   */
  @Put(':id/entretien')
  @RequierePermission(PERMISSIONS.PERFORMANCE_ENTRETIEN_SAISIR)
  async enregistrerEntretien(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(entretienSchema)) corps: EntretienInput,
  ): Promise<EntretienLu> {
    return this.entretiens.enregistrer(id, await this.monDossier(requete), corps);
  }

  /** Une action convenue (`CA-3`). */
  @Post(':id/entretien/actions')
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.PERFORMANCE_ENTRETIEN_SAISIR)
  async ajouterAction(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(actionDeveloppementSchema)) corps: ActionDeveloppementInput,
  ): Promise<EntretienLu> {
    return this.entretiens.ajouterAction(id, await this.monDossier(requete), corps);
  }

  /**
   * Fait avancer une action (`CA-3`).
   *
   * Le chemin part de l'**action** et non de l'évaluation : une action est
   * déjà désignée sans ambiguïté, et faire porter les deux identifiants
   * aurait créé un couple à vérifier — c'est-à-dire un endroit où se tromper.
   */
  @Patch('actions/:actionId')
  @RequierePermission(PERMISSIONS.PERFORMANCE_ENTRETIEN_SAISIR)
  async avancerAction(
    @Req() requete: Request,
    @Param('actionId', zodPipe(idModeleSchema)) actionId: string,
    @Body(zodPipe(avancementActionSchema)) corps: AvancementActionInput,
  ): Promise<EntretienLu> {
    return this.entretiens.avancerAction(actionId, await this.monDossier(requete), corps);
  }

  private monDossier(requete: Request): Promise<string> {
    return exigerMonDossier(this.prisma, requete, 'employee record');
  }
}
