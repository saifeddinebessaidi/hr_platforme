import { join } from 'node:path';
import {
  CATEGORIES_DOCUMENT,
  DOMAINES_FICHIER,
  NAVIGATION,
  PERMISSIONS,
  SYSTEM_ROLES,
} from '@hrp/shared';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppModule } from '../app.module';
import {
  MESSAGE_CADRAGE,
  MOTIFS_RECRUTEMENT_EXTERNE,
  NOMS_CANDIDATURE_INTERNE,
  fautifs,
  lireSource,
  motifsRecrutementExterne,
  nomsDeclaresPrisma,
  segmentsDeRoutesWeb,
} from '../../test/perimetre-recrutement';
import { inventaireDesRoutes, type RouteDeclaree } from '../../test/route-inventory';

/**
 * Ce que la plateforme n'a pas, côté recrutement (HRP-116, `CA-POS-02`,
 * `TST-021`, `RG-POS-04`).
 *
 * Deuxième filet de cadrage du produit, après celui de `HRP-085`, et bâti
 * sur le même mécanisme (`test/perimetre.ts`) : une décision de cadrage se
 * vérifie, et elle se vérifie partout où un nom se déclare — schéma, routes
 * d'API, routes du web, navigation, permissions, rôles, catégories de
 * documents.
 *
 * **Le filet se vérifie d'abord sur des noms fabriqués** (`HRP-074`,
 * `HRP-085`, `HRP-090`, même exigence) : un contrôle qui ne trouve jamais
 * rien laisse passer tout ce qu'on lui soumet. Il est donc passé sur des
 * noms fautifs inventés avant d'être passé sur le code.
 */

const RACINE = join(__dirname, '..', '..');

/**
 * Les noms fautifs d'un lot — **avec la décision de cadrage en tête**
 * (`CA-6`).
 *
 * Jest n'attache pas de message à une assertion (`HRP-074`) : le rappel
 * voyage donc dans la valeur comparée, et c'est lui qu'on lit en premier
 * dans le diff. Sans trouvaille, la liste est vide et le message ne
 * s'affiche pas — un test vert n'a rien à rappeler.
 */
const detecter = (noms: readonly string[]): string[] => {
  const trouvailles = fautifs(noms, motifsRecrutementExterne);
  return trouvailles.length === 0 ? [] : [MESSAGE_CADRAGE, ...trouvailles];
};

describe('Le filet se vérifie lui-même — CA-6', () => {
  it.each([
    ['candidat', 'CANDIDAT'],
    ['candidatExterne', 'CANDIDAT'],
    ['candidat_externe', 'CANDIDAT'],
    ['CandidatsController.lister', 'CANDIDAT'],
    ['/recrutement/candidats', 'CANDIDAT'],
    ['externalCandidate', 'CANDIDAT'],
    ['job_applicant', 'CANDIDAT'],
    ['postulantId', 'CANDIDAT'],
    ['cv', 'CV'],
    ['cv_url', 'CV'],
    ['cvFichierId', 'CV'],
    ['curriculumVitae', 'CV'],
    ['resumeUpload', 'CV'],
    ['interview', 'ENTRETIEN_EXTERNE'],
    ['interviewSlot', 'ENTRETIEN_EXTERNE'],
    ['/recrutement/interviews', 'ENTRETIEN_EXTERNE'],
    ['entretien_recrutement', 'ENTRETIEN_EXTERNE'],
    ['entretienExterne', 'ENTRETIEN_EXTERNE'],
    ['offreEmploiRecue', 'OFFRE_RECUE'],
    ['candidature_recue', 'OFFRE_RECUE'],
    ['applicationReceived', 'OFFRE_RECUE'],
  ])('signale « %s » (%s)', (nom, code) => {
    expect(motifsRecrutementExterne(nom).map((motif) => motif.code)).toContain(code);
  });

  it.each([
    // Le vocabulaire du produit, qui doit rester lisible.
    'JobRequest',
    'demande_poste',
    'ExternalPosting',
    'publication_externe',
    'offer_url',
    'postes.publication.configurer',
    'Employee',
    'employee_hired_id',
    'Skill',
    'competence_poste',
    // `HRP-091` : l'entretien annuel d'un salarié n'est pas un entretien de
    // recrutement. Un filet qui refuse le mot juste finit désactivé.
    'Entretien',
    'entretien_consigne',
    'EntretienController.consigner',
    '/performance/evaluations/:evaluationId/entretien',
    'reprendreApresPause',
    'syntheseDuPoste',
  ])('laisse passer « %s »', (nom) => {
    expect(motifsRecrutementExterne(nom)).toEqual([]);
  });

  it.each([
    'InternalApplication',
    'candidature_interne',
    'CandidatureInterne',
    'postes.candidature.soumettre',
    'postes.candidature.consulter',
    '/moi/postes/:posteId/candidature',
    'candidatureInterneId',
  ])('laisse passer « %s » — une candidature interne n’est pas visée (CA-7)', (nom) => {
    expect(motifsRecrutementExterne(nom)).toEqual([]);
  });

  it('exempte nommément les noms de candidats **internes** (CA-7)', () => {
    for (const exemption of NOMS_CANDIDATURE_INTERNE) {
      expect(motifsRecrutementExterne(exemption.nom)).toEqual([]);
      expect(exemption.raison).not.toEqual('');
    }
  });

  it('signale « resume », faux ami assumé', () => {
    // En anglais c'est un CV, et c'est sous ce nom qu'un CV entrerait sans
    // jamais porter le mot « candidat ». Un `resumeDeLOffre` légitime
    // demandera une exemption nommée, jamais un motif desserré (`HRP-099`).
    expect(motifsRecrutementExterne('resumeDuPoste').map((m) => m.code)).toContain('CV');
  });

  it('n’exempte que ce qui est nommé : une variante proche échoue encore', () => {
    // Le motif reste large, c'est l'exemption qui est étroite (`HRP-099`).
    expect(motifsRecrutementExterne('candidatsExternes').map((m) => m.code)).toContain('CANDIDAT');
    expect(motifsRecrutementExterne('CandidatsController.lister').map((m) => m.code)).toContain(
      'CANDIDAT',
    );
  });

  it('couvre les quatre formes proscrites par le cadrage', () => {
    expect(MOTIFS_RECRUTEMENT_EXTERNE.map((motif) => motif.code)).toEqual([
      'CANDIDAT',
      'CV',
      'ENTRETIEN_EXTERNE',
      'OFFRE_RECUE',
    ]);
  });

  it('rappelle la décision de cadrage et renvoie à la documentation — CA-6', () => {
    expect(MESSAGE_CADRAGE).toContain('RG-POS-04');
    expect(MESSAGE_CADRAGE).toContain('perimetre-produit');
    // Le rappel voyage **dans la valeur comparée** : Jest n'attache pas de
    // message à une assertion, et un tableau de noms nus laisserait
    // chercher quelle décision est en cause.
    expect(detecter(['candidatExterne'])[0]).toEqual(MESSAGE_CADRAGE);
    expect(detecter(['JobRequest'])).toEqual([]);
  });
});

describe('CA-1, CA-2, CA-3 — aucun écran, endpoint ni table de recrutement externe', () => {
  let routes: RouteDeclaree[];

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    routes = inventaireDesRoutes(module.get(ModulesContainer), module.get(Reflector));
  });

  it('aucune route de l’API — CA-3', () => {
    // Les chemins **et** les noms de handlers : une route nommée
    // `lister` sous un contrôleur `CandidatsController` ne se lit que par le
    // second (`HRP-032`, même énumération pour toute la suite).
    expect(routes.length).toBeGreaterThan(100);
    expect(detecter(routes.flatMap((route) => [route.chemin, route.nom]))).toEqual([]);
  });

  it('aucun modèle, champ ni colonne du schéma — CA-2', () => {
    const noms = nomsDeclaresPrisma(lireSource(join(RACINE, 'prisma', 'schema.prisma')));
    expect(noms.length).toBeGreaterThan(200);
    expect(detecter(noms)).toEqual([]);
  });

  it('échouerait si une table de candidats externes apparaissait — CA-2', () => {
    /*
     * « Ajouter volontairement une table `candidat_externe` et vérifier
     * l'échec », dit le ticket. On le fait sur un **schéma fabriqué** plutôt
     * que sur le vrai : écrire puis retirer une migration pour éprouver un
     * test laisserait, le jour où la passe est tuée au milieu, une table que
     * personne n'a décidée. La lecture du schéma est la même fonction, et
     * c'est elle qui est éprouvée (`HRP-074`, `HRP-085`, `HRP-090`).
     */
    const schemaFabrique = `
model CandidatExterne {
  id       String  @id
  cvUrl    String? @map("cv_url")
  resume   String?
  @@map("candidat_externe")
}

enum StatutEntretien {
  INTERVIEW_PLANIFIE
}
`;
    expect(fautifs(nomsDeclaresPrisma(schemaFabrique), motifsRecrutementExterne).sort()).toEqual(
      [
        'CandidatExterne → candidat externe',
        'cvUrl → CV ou curriculum',
        'cv_url → CV ou curriculum',
        'candidat_externe → candidat externe',
        'resume → CV ou curriculum',
        'INTERVIEW_PLANIFIE → entretien de recrutement externe',
      ].sort(),
    );
  });

  it('aucune route du web — CA-1', () => {
    const segments = segmentsDeRoutesWeb(join(RACINE, '..', 'web', 'src', 'app'));
    expect(segments.length).toBeGreaterThan(10);
    expect(detecter(segments)).toEqual([]);
  });

  it('aucune entrée de navigation — CA-1', () => {
    expect(
      detecter(NAVIGATION.flatMap((entree) => [entree.id, entree.href, entree.labelKey])),
    ).toEqual([]);
  });
});

describe('CA-4 — le stockage de fichiers', () => {
  it('ne déclare aucune catégorie de document de type CV de candidat', () => {
    expect(detecter([...CATEGORIES_DOCUMENT])).toEqual([]);
  });

  it('range les documents dans cinq catégories, toutes rattachées à un salarié', () => {
    // Un filtre par motif dit ce qui n'existe pas ; cette liste dit ce qui
    // existe (`HRP-085`). Une sixième catégorie demande une décision, même
    // si son nom est irréprochable — c'est exactement ainsi qu'un « CV »
    // entrerait, sous le nom « DOSSIER_CANDIDATURE ».
    expect([...CATEGORIES_DOCUMENT]).toEqual([
      'CONTRAT',
      'AVENANT',
      'ATTESTATION',
      'DIPLOME',
      'AUTRE',
    ]);
  });

  it('n’ouvre aucun domaine de stockage au recrutement externe', () => {
    expect(detecter([...DOMAINES_FICHIER])).toEqual([]);
  });
});

describe('CA-5 — le catalogue de permissions', () => {
  it('ne porte aucune permission de candidat externe', () => {
    expect(detecter(Object.values(PERMISSIONS))).toEqual([]);
  });

  it('ne déclare aucun rôle de recruteur externe', () => {
    expect(detecter(SYSTEM_ROLES.map((role) => role.code))).toEqual([]);
  });

  it('n’ouvre les candidatures qu’à trois permissions, nommées et internes', () => {
    // La liste dit ce qui existe : une quatrième permission `postes.
    // candidature.*` demande une décision, et c'est par là qu'une
    // candidature externe entrerait sans jamais porter le mot.
    const candidature = Object.values(PERMISSIONS).filter((code) =>
      code.startsWith('postes.candidature.'),
    );
    expect(candidature.sort()).toEqual([
      'postes.candidature.consulter',
      'postes.candidature.soumettre',
    ]);
  });
});
