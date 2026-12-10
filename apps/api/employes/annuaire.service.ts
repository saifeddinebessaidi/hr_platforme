import { Injectable } from '@nestjs/common';
import {
  colonnesExport,
  dateFrancaise,
  ligneCsv,
  paginate,
  toSkipTake,
  type AnnuaireQuery,
  type ColonneExport,
  type DroitsExport,
  type ExportAnnuaireQuery,
  type FicheAnnuaire,
  type Paginated,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { PrismaService } from '../prisma/prisma.service';
import { ordreAnnuaire, whereAnnuaire } from './annuaire-query';

/**
 * L'annuaire (HRP-041).
 *
 * Un service à part du dossier employé, et non une méthode de plus sur
 * `EmployesService`, parce qu'il obéit à des règles opposées sur les deux
 * points qui comptent :
 *
 *  • **il ignore la portée d'autorisation**, là où la fiche s'y plie ;
 *  • **il ne rend presque rien**, là où la fiche rend tout ce que l'appelant
 *    a le droit de lire.
 *
 * Les mêler ferait de la portée un paramètre, et d'un oubli de ce paramètre
 * une divulgation. Séparés, chacun n'a qu'un comportement.
 */

/** Colonnes lues. Écrites une fois : ce qui n'est pas ici ne sort pas (`CA-2`). */
const COLONNES = {
  id: true,
  firstName: true,
  lastName: true,
  jobTitle: true,
  workEmail: true,
  departmentId: true,
  siteId: true,
  managerId: true,
} as const;

interface LigneAnnuaire {
  id: string;
  firstName: string;
  lastName: string;
  jobTitle: string;
  workEmail: string;
  departmentId: string;
  siteId: string;
  managerId: string | null;
}

function ficheAnnuaire(ligne: LigneAnnuaire): FicheAnnuaire {
  return {
    id: ligne.id,
    prenom: ligne.firstName,
    nom: ligne.lastName,
    poste: ligne.jobTitle,
    emailPro: ligne.workEmail,
    departementId: ligne.departmentId,
    siteId: ligne.siteId,
    managerId: ligne.managerId,
  };
}

@Injectable()
export class AnnuaireService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Une page d'annuaire.
   *
   * **Lue hors portée d'autorisation**, et c'est la décision centrale du
   * ticket. Le rôle Employé implicite est accordé en portée `propre` : sous
   * portée, un salarié ne verrait que lui-même, et un manager que son équipe —
   * un annuaire qui ne contient pas ses collègues n'est pas un annuaire.
   *
   * Ce qui rend la levée acceptable est la **projection** : nom, poste,
   * rattachements et adresse professionnelle. Rien de confidentiel n'y
   * transite, et c'est pourquoi les deux décisions vivent dans le même
   * fichier — l'une ne tient que par l'autre.
   *
   * L'isolation par entreprise n'est **pas** levée : `runWithoutAuthzScope` ne
   * touche qu'à la portée (`HRP-017`), jamais au `tenant_id` (`HRP-011`).
   */
  async rechercher(query: AnnuaireQuery): Promise<Paginated<FicheAnnuaire>> {
    const where = whereAnnuaire(query);

    // `await` **à l'intérieur** de la sortie de portée : une promesse Prisma
    // ne s'exécute qu'à sa résolution, et la rendre au contexte appelant la
    // ferait repasser par la portée qu'on vient de quitter. La panne serait
    // silencieuse — la requête réussit et ne rend presque rien.
    return runWithoutAuthzScope(async () => {
      const lignes = await this.prisma.db.employee.findMany({
        where,
        select: COLONNES,
        orderBy: ordreAnnuaire(query.tri, query.sens),
        ...toSkipTake(query),
      });
      const total = await this.prisma.db.employee.count({ where });

      return paginate(lignes.map(ficheAnnuaire), total, query);
    });
  }

  /**
   * Écrit l'annuaire filtré, **par lots** (`HRP-042`, CA-5).
   *
   * Trois décisions tiennent cette méthode :
   *
   *  • **elle n'accumule rien.** Chaque lot part à `ecrire` et est oublié ;
   *    la mémoire ne grandit pas avec le nombre de lignes, qu'il y en ait
   *    cinq mille ou cinquante mille ;
   *  • **elle avance par curseur**, jamais par décalage : une écriture
   *    concurrente ne peut donc ni dupliquer ni escamoter une ligne déjà
   *    écrite, et aucune transaction n'a à rester ouverte pendant qu'on écrit
   *    dans le socket d'un client lent ;
   *  • **l'ordre est celui de l'écran** (`CA-2`) : le même `where` et le même
   *    `orderBy` que la liste.
   *
   * Rend le nombre de lignes écrites, que le contrôleur porte au journal.
   */
  async exporter(
    filtres: ExportAnnuaireQuery,
    droits: DroitsExport,
    ecrire: (bloc: string) => Promise<void>,
  ): Promise<number> {
    const colonnes = colonnesExport(droits);
    const where = whereAnnuaire({ ...filtres, page: 1, pageSize: TAILLE_DE_LOT_EXPORT });
    const orderBy = ordreAnnuaire(filtres.tri, filtres.sens);

    const select = {
      ...COLONNES,
      ...(droits.fiche
        ? {
            employeeNumber: true,
            hireDate: true,
            manager: { select: { firstName: true, lastName: true } },
          }
        : {}),
      ...(droits.coordonnees
        ? {
            phone: true,
            personalPhone: true,
            personalEmail: true,
            address: true,
            postalCode: true,
            city: true,
            country: true,
          }
        : {}),
      ...(droits.salaire
        ? { salary: { select: { amount: true, currency: true, effectiveFrom: true } } }
        : {}),
      department: { select: { name: true } },
      site: { select: { name: true } },
    };

    let curseur: string | undefined;
    let ecrites = 0;

    for (;;) {
      // Pagination **par curseur** et non par décalage. Le décalage n'est
      // cohérent que sur un instantané : une embauche enregistrée pendant
      // l'export décalerait les lots suivants, et une personne sortirait deux
      // fois ou pas du tout — une erreur silencieuse, dans un fichier que
      // plus personne ne recoupera.
      //
      // Le curseur évite l'instantané, donc la transaction, donc la connexion
      // retenue pendant qu'on écrit dans le socket d'un client lent. L'ordre
      // se termine par `id`, ce qui le rend total : aucune ligne déjà écrite
      // ne peut reparaître.
      const lot = (await runWithoutAuthzScope(async () =>
        this.prisma.db.employee.findMany({
          where,
          select,
          orderBy,
          take: TAILLE_DE_LOT_EXPORT,
          ...(curseur ? { cursor: { id: curseur }, skip: 1 } : {}),
        }),
      )) as unknown as LigneExport[];

      if (lot.length === 0) break;

      // Un seul `write` par lot, et non un par ligne : cinq mille écritures
      // de cinquante octets sont cinq mille allers-retours vers le socket,
      // pour un fichier qui tient en dix blocs.
      let bloc = '';
      for (const ligne of lot) {
        const valeurs = valeursExport(ligne);
        bloc += ligneCsv(colonnes.map((colonne) => valeurs[colonne.cle] ?? ''));
      }
      await ecrire(bloc);

      ecrites += lot.length;
      curseur = (lot[lot.length - 1] as LigneExport).id;
      if (lot.length < TAILLE_DE_LOT_EXPORT) break;
    }

    return ecrites;
  }
}

// ---------------------------------------------------------------------------
// Export — HRP-042
// ---------------------------------------------------------------------------

/**
 * Taille d'un lot de lecture.
 *
 * Assez grand pour que 5 000 lignes tiennent en dix allers-retours, assez
 * petit pour qu'aucun n'occupe la mémoire — c'est tout l'objet de `CA-5`.
 */
export const TAILLE_DE_LOT_EXPORT = 500;

/** Ligne lue pour l'export : la projection de l'annuaire, plus les options. */
interface LigneExport extends LigneAnnuaire {
  employeeNumber?: string;
  hireDate?: Date;
  phone?: string | null;
  personalPhone?: string | null;
  personalEmail?: string | null;
  address?: string | null;
  postalCode?: string | null;
  city?: string | null;
  country?: string | null;
  department?: { name: string } | null;
  site?: { name: string } | null;
  manager?: { firstName: string; lastName: string } | null;
  salary?: { amount: { toFixed(n: number): string }; currency: string; effectiveFrom: Date } | null;
}

/** `Date` → date civile. Le CSV la reformate ensuite en `JJ/MM/AAAA`. */
function civile(valeur: Date | null | undefined): string | null {
  return valeur ? valeur.toISOString().slice(0, 10) : null;
}

/**
 * Toutes les valeurs possibles d'une ligne, par clé de colonne.
 *
 * Construites **sans se soucier des droits** : c'est `colonnesExport` qui
 * décide de ce qui sort, et une seule décision vaut mieux que deux qui
 * pourraient différer. Ce que la requête n'a pas lu reste vide.
 */
function valeursExport(ligne: LigneExport): Record<string, string> {
  return {
    nom: ligne.lastName,
    prenom: ligne.firstName,
    poste: ligne.jobTitle,
    emailPro: ligne.workEmail,
    departement: ligne.department?.name ?? '',
    site: ligne.site?.name ?? '',
    matricule: ligne.employeeNumber ?? '',
    manager: ligne.manager ? `${ligne.manager.firstName} ${ligne.manager.lastName}` : '',
    dateEmbauche: dateFrancaise(civile(ligne.hireDate)),
    telephone: ligne.phone ?? '',
    telephonePersonnel: ligne.personalPhone ?? '',
    emailPersonnel: ligne.personalEmail ?? '',
    adresse: ligne.address ?? '',
    codePostal: ligne.postalCode ?? '',
    ville: ligne.city ?? '',
    pays: ligne.country ?? '',
    salaire: ligne.salary?.amount.toFixed(2) ?? '',
    devise: ligne.salary?.currency ?? '',
    salaireEffetAu: dateFrancaise(civile(ligne.salary?.effectiveFrom)),
  };
}

/** En-tête du fichier, dans l'ordre des colonnes retenues. */
export function enteteCsv(colonnes: readonly ColonneExport[]): string {
  return ligneCsv(colonnes.map((colonne) => colonne.entete));
}
