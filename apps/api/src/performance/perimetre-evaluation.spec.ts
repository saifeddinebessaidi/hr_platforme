import { join } from 'node:path';
import { NAVIGATION, PERMISSIONS, SYSTEM_ROLES } from '@hrp/shared';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppModule } from '../app.module';
import {
  MOTIFS_INTERDITS,
  lireSource,
  motifsInterdits,
  nomsDeclaresPrisma,
  segmentsDeRoutesWeb,
} from '../../test/perimetre-evaluation';
import { inventaireDesRoutes, type RouteDeclaree } from '../../test/route-inventory';

/**
 * Ce que la plateforme n'a pas (HRP-085, `CA-4`, `CA-5`, `CA-6`).
 *
 * Le cadrage produit est une décision, et une décision se vérifie. On teste
 * d'ordinaire la présence de la bonne fonctionnalité ; ici on teste
 * l'**absence** des mauvaises — `CA-POS-02` fera de même pour le recrutement
 * externe.
 *
 * Le filet lui-même vit dans `test/perimetre-evaluation.ts`, et il **se
 * vérifie d'abord sur des noms fabriqués** : un contrôle qui ne trouve jamais
 * rien laisse passer tout ce qu'on lui soumet (`HRP-074`, même exigence).
 */

const RACINE = join(__dirname, '..', '..');

describe('Le filet se vérifie lui-même — CA-6', () => {
  it.each([
    ['selfReview', 'AUTO_EVALUATION'],
    ['self_review', 'AUTO_EVALUATION'],
    ['/performance/selfreview', 'AUTO_EVALUATION'],
    ['autoEvaluation', 'AUTO_EVALUATION'],
    ['auto_evaluation_enabled', 'AUTO_EVALUATION'],
    ['EvaluationController.autoNotation', 'AUTO_EVALUATION'],
    ['peerFeedback', 'PAIR'],
    ['peer_review', 'PAIR'],
    ['evaluation_entre_pairs', 'PAIR'],
    ['/performance/evaluations/360', 'TROIS_CENT_SOIXANTE'],
    ['feedback360', 'TROIS_CENT_SOIXANTE'],
    ['feedbackAscendant', 'ASCENDANT'],
    ['upward_feedback', 'ASCENDANT'],
    ['reponseAnonyme', 'ANONYMAT'],
    ['is_anonymous', 'ANONYMAT'],
  ])('signale « %s » (%s)', (nom, code) => {
    expect(motifsInterdits(nom).map((motif) => motif.code)).toContain(code);
  });

  it.each([
    'evaluation',
    'EvaluationAnswer',
    'evaluator_id',
    'EvaluationController.soumettre',
    '/performance/evaluations/:id/soumettre',
    'performance.evaluation.saisir',
    'scoreDetail',
    'not_applicable',
    'ponderationsEffectives',
  ])('laisse passer « %s »', (nom) => {
    expect(motifsInterdits(nom)).toEqual([]);
  });

  it.each([
    'anonymizedAt',
    'anonymized_at',
    'employes.donnees.anonymiser',
    'DonneesEmployeController.anonymiser',
    '/employes/:employeId/donnees/anonymisation',
  ])('laisse passer « %s », exempté nommément (HRP-099)', (nom) => {
    expect(motifsInterdits(nom)).toEqual([]);
  });

  it('n’exempte que ce qui est nommé : une variante proche échoue encore', () => {
    // La racine reste large : c'est l'exemption qui est étroite, et non le
    // motif. `anonymiseur` n'est pas dans la liste, donc il est signalé.
    expect(motifsInterdits('reponseAnonymisee').map((motif) => motif.code)).toContain('ANONYMAT');
    expect(motifsInterdits('anonymizedBy').map((motif) => motif.code)).toContain('ANONYMAT');
  });

  it('couvre les cinq formes proscrites par le cadrage', () => {
    expect(MOTIFS_INTERDITS.map((motif) => motif.code)).toEqual([
      'AUTO_EVALUATION',
      'PAIR',
      'TROIS_CENT_SOIXANTE',
      'ASCENDANT',
      'ANONYMAT',
    ]);
  });
});

describe('CA-4 — aucun écran, endpoint ou table de ces natures', () => {
  let routes: RouteDeclaree[];

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    routes = inventaireDesRoutes(module.get(ModulesContainer), module.get(Reflector));
  });

  it('aucune route de l’API', () => {
    expect(fautifs(routes.flatMap((route) => [route.chemin, route.nom]))).toEqual([]);
  });

  it('aucun modèle, champ ni colonne du schéma', () => {
    // Les noms **déclarés** seulement : les commentaires `///` portent la
    // décision, et la prose qui explique « pas de 360° » n'est pas une
    // fonctionnalité 360°.
    const noms = nomsDeclaresPrisma(lireSource(join(RACINE, 'prisma', 'schema.prisma')));
    expect(noms.length).toBeGreaterThan(200);
    expect(fautifs(noms)).toEqual([]);
  });

  it('aucune route du web', () => {
    const segments = segmentsDeRoutesWeb(join(RACINE, '..', 'web', 'src', 'app'));
    expect(segments.length).toBeGreaterThan(10);
    expect(fautifs(segments)).toEqual([]);
  });

  it('aucune entrée de navigation', () => {
    expect(
      fautifs(NAVIGATION.flatMap((entree) => [entree.id, entree.href, entree.labelKey])),
    ).toEqual([]);
  });
});

describe('CA-5 — le catalogue de permissions', () => {
  it('ne porte aucune permission d’auto-évaluation ni de feedback ascendant', () => {
    expect(fautifs(Object.values(PERMISSIONS))).toEqual([]);
  });

  it('n’ouvre la saisie qu’à cinq permissions d’évaluation, nommées', () => {
    // Un filtre par motif dit ce qui n'existe pas ; cette liste dit ce qui
    // existe. Ajouter une permission d'évaluation demande donc une décision
    // explicite, même si son nom est irréprochable.
    //
    // La quatrième est `finaliser` (`HRP-086`) : elle a demandé cette
    // décision, et c'était le but. Elle sépare l'acte du manager — rendre sa
    // copie — de celui des RH, qui en fait un acte de gestion.
    //
    // La cinquième est `superviser` (`HRP-089`), et elle a demandé la même
    // décision. Elle ne saisit rien : elle ouvre la **relecture** de
    // n'importe quelle évaluation de l'entreprise, là où `consulter` ouvre la
    // sienne à l'évalué et `saisir` désigne les évaluateurs (`HRP-081`). Elle
    // est distincte de `finaliser` et de `rouvrir` parce qu'un auditeur peut
    // avoir à relire sans jamais décider — et elle reste hors de
    // `RG-EVA-02` : relire n'est pas s'évaluer.
    const evaluation = Object.values(PERMISSIONS).filter((code) =>
      code.startsWith('performance.evaluation.'),
    );
    expect(evaluation.sort()).toEqual([
      'performance.evaluation.consulter',
      'performance.evaluation.finaliser',
      'performance.evaluation.rouvrir',
      'performance.evaluation.saisir',
      'performance.evaluation.superviser',
      'performance.evaluation.valider',
    ]);
  });

  it('ne confie la saisie qu’au manager — RG-EVA-01', () => {
    // Le responsable RH rouvre et consulte ; il ne saisit pas. Lui ouvrir la
    // saisie aurait créé une seconde définition de « qui évalue ».
    const porteurs = SYSTEM_ROLES.filter((role) =>
      role.permissions.includes(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR),
    ).map((role) => role.code);
    expect(porteurs).toEqual(['manager']);
  });

  it('ne déclare aucun rôle de pair ni d’évaluateur distinct', () => {
    expect(fautifs(SYSTEM_ROLES.map((role) => role.code))).toEqual([]);
  });
});

/** Les noms fautifs, avec le motif qu'ils portent : un échec doit se lire. */
function fautifs(noms: readonly string[]): string[] {
  return noms
    .map((nom) => ({ nom, motifs: motifsInterdits(nom) }))
    .filter((ligne) => ligne.motifs.length > 0)
    .map((ligne) => `${ligne.nom} → ${ligne.motifs.map((motif) => motif.libelle).join(', ')}`);
}
