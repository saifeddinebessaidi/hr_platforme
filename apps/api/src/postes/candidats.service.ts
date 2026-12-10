import {
  SEUIL_CANDIDAT_INTERNE_CENTIEMES,
  couvertureCompetences,
  estCandidatInterne,
  type ApercuCandidatsInterne,
  type PrevisualiserCandidatsInput,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Aperçu de faisabilité interne (`HRP-107`, `CA-3`).
 *
 * Quatre décisions le portent.
 *
 * **La règle de couverture a un seul auteur**, et c'est la fonction pure que
 * `HRP-110` reprendra comme première composante de son score. L'écrire ici
 * puis là aurait produit deux réponses — l'aperçu annonçant huit candidats,
 * la correspondance détaillée en classant six — sans que personne sache
 * laquelle croire (`HRP-059`, même engagement sur le décompte d'une absence).
 *
 * **La portée est levée, et ce qui le rend acceptable est la projection**
 * (`HRP-041`, `HRP-057`, même arbitrage) : sous la portée d'un manager,
 * l'aperçu aurait compté son équipe et annoncé « 0 candidat » là où
 * l'entreprise en compte douze — c'est-à-dire exactement l'inverse de ce que
 * `CA-3` sert. Il n'en sort **aucune ligne nominative** : un compte, un
 * effectif, un seuil.
 *
 * **Le compte ne se resserre pas.** Il n'accepte ni département, ni site, ni
 * grade : sans sélecteur de population il ne peut pas servir de sonde
 * — « combien de gens du département X savent faire Y ? », resserré jusqu'à
 * en désigner un. La confidentialité est posée comme une **forme**
 * (`HRP-072`, `HRP-090`) plutôt que par un seuil de masquage emprunté au
 * moteur de rapports, qui aurait été une seconde définition appliquée hors de
 * son contexte (`HRP-095`).
 *
 * **Les partis et les pré-intégrations sortent**, par le `where` et non après
 * coup (`CA-7` de `HRP-110`, posé ici pour la même raison) : compter comme
 * candidat interne quelqu'un qui a quitté l'entreprise ferait d'un poste
 * « pourvoyable en interne » une impasse découverte à l'entretien.
 */
@Injectable()
export class CandidatsInternesService {
  constructor(private readonly prisma: PrismaService) {}

  async previsualiser(input: PrevisualiserCandidatsInput): Promise<ApercuCandidatsInterne> {
    const requises = input.competences.filter((exigence) => exigence.exigence === 'REQUISE');

    /*
     * **Rien d'exigé n'est pas tout le monde** (`HRP-083`, `HRP-092`, même
     * famille) : un formulaire encore vide annoncerait sinon que l'entreprise
     * entière convient. On ne lit alors même pas la base — l'aperçu se
     * rappelle à chaque frappe, et compter l'effectif pour rendre `null`
     * aurait été une requête par caractère tapé.
     */
    if (requises.length === 0) {
      return {
        candidatsCount: null,
        effectifConsidere: 0,
        seuilCentiemes: SEUIL_CANDIDAT_INTERNE_CENTIEMES,
        requisesCount: 0,
      };
    }

    /*
     * `await` **à l'intérieur** de `runWithoutAuthzScope` : une promesse
     * Prisma ne s'exécute qu'à sa résolution, et la rendre sans l'attendre
     * repasserait par la portée qu'on croyait avoir quittée (`HRP-092`,
     * piège rencontré).
     */
    const dossiers = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findMany({
          where: {
            tenantId: requireTenantId(),
            status: { in: [...STATUTS_CANDIDATS] },
          },
          select: {
            id: true,
            // Une seule requête, et **seulement les compétences exigées** :
            // charger tout le référentiel détenu de deux mille dossiers pour
            // n'en lire que trois serait le N+1 écrit en une fois.
            competences: {
              where: { skillId: { in: input.competences.map((e) => e.competenceId) } },
              select: { skillId: true, level: true },
            },
          },
        }),
    );

    let candidats = 0;
    for (const dossier of dossiers) {
      const couverture = couvertureCompetences(
        input.competences,
        dossier.competences.map((competence) => ({
          competenceId: competence.skillId,
          niveau: competence.level,
        })),
      );
      if (estCandidatInterne(couverture)) candidats += 1;
    }

    return {
      candidatsCount: candidats,
      effectifConsidere: dossiers.length,
      seuilCentiemes: SEUIL_CANDIDAT_INTERNE_CENTIEMES,
      requisesCount: requises.length,
    };
  }
}

/**
 * Qui peut être candidat interne.
 *
 * Une **liste déclarée** et non « tout sauf parti » (`HRP-080`, `HRP-088`) :
 * une négation aurait rendu candidat d'office tout statut ajouté demain,
 * sans que personne ait décidé qu'il le devait.
 */
const STATUTS_CANDIDATS = ['ACTIVE', 'NOTICE'] as const;
