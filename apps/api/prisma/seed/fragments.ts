import { competencesFragment } from './fragments/competences';
import { demoFragment } from './fragments/demo';
import { evaluationTemplatesFragment } from './fragments/evaluation-templates';
import { fichesPosteFragment } from './fragments/fiches-poste';
import { politiquesPrimeFragment } from './fragments/politiques-prime';
import { rolesFragment } from './fragments/roles';
import { tenantsFragment } from './fragments/tenants';
import { usersFragment } from './fragments/users';
import type { SeedFragment } from './runner';

/**
 * Fragments du jeu de données de démonstration, **dans l'ordre d'application**.
 * L'ordre porte les dépendances : une entreprise avant ses employés.
 *
 * Le jeu décrit par `HRP-002` se construit au fil des tickets qui créent les
 * entités correspondantes :
 *
 * | Fragment            | Débloqué par     | État    |
 * |---------------------|------------------|---------|
 * | `tenants`           | HRP-010          | fait    |
 * | `users`             | HRP-012, HRP-013 | fait    |
 * | `roles`             | HRP-016          | fait    |
 * | `evaluation-templates` | HRP-077       | fait    |
 * | `competences`       | HRP-105          | fait    |
 * | `fiches-poste`      | HRP-109          | fait    |
 * | `politiques-prime`  | HRP-117          | fait    |
 * | `demo-medina`       | HRP-033 à 127    | fait    |
 *
 * Règle d'écriture d'un fragment : **uniquement des `upsert` sur une clé
 * naturelle stable**, jamais de `create`. C'est ce qui rend le seed rejouable.
 */
export const fragments: readonly SeedFragment<unknown>[] = [
  tenantsFragment,
  usersFragment,
  rolesFragment,
  evaluationTemplatesFragment,
  competencesFragment,
  // Après `competences` : une fiche cite le référentiel, et une clé étrangère
  // ne s'invente pas (`CA-6`).
  fichesPosteFragment,
  // Indépendant du reste : une politique de primes ne cite ni compétence ni
  // dossier — elle **déclare** comment on s'en servira (`HRP-117`).
  politiquesPrimeFragment,
  // En dernier : il cite les comptes, la grille d'évaluation et la structure
  // qu'il crée lui-même — sites, départements et dossiers d'abord.
  demoFragment,
];
