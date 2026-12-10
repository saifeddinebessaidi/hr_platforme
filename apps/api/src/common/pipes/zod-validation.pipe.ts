import { Injectable, type ArgumentMetadata, type PipeTransform } from '@nestjs/common';
import type { ApiErrorDetail } from '@hrp/shared';
import { type z } from 'zod';
import { ApiException } from '../errors/api-exception';

/**
 * Valide le corps ou les paramètres d'une requête contre un schéma Zod
 * importé de `packages/shared` (HRP-007).
 *
 * Le schéma est le même que celui qui type le formulaire côté web : une seule
 * définition, donc aucune divergence possible entre ce que l'API accepte et ce
 * que le front envoie.
 */
@Injectable()
export class ZodValidationPipe<TSchema extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: TSchema) {}

  transform(value: unknown, _metadata: ArgumentMetadata): z.infer<TSchema> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw ApiException.validation(toDetails(result.error));
    }
    return result.data as z.infer<TSchema>;
  }
}

/**
 * Traduit les problèmes Zod en détails d'erreur : chemin du champ, contrainte
 * violée sous forme de code, paramètres de la contrainte. **Jamais la valeur
 * reçue** — elle peut contenir un mot de passe ou un salaire.
 *
 * Une règle métier posée par `superRefine` remonte son propre code par
 * `params.rule` : `issue.code` vaudrait `custom` pour toutes, et l'écran
 * devrait alors analyser une phrase française pour savoir laquelle a joué
 * (`HRP-007`, `HRP-035`).
 */
export function toDetails(error: z.ZodError): ApiErrorDetail[] {
  return error.issues.map((issue) => {
    const detail: ApiErrorDetail = {
      field: issue.path.map(String).join('.') || '(root)',
      rule: regleMetier(issue) ?? issue.code,
    };
    const params = extractParams(issue);
    return params ? { ...detail, params } : detail;
  });
}

/** Code de règle métier porté par une contrainte `custom`, s'il y en a un. */
function regleMetier(issue: z.core.$ZodIssue): string | undefined {
  if (issue.code !== 'custom') return undefined;
  const regle = (issue as { params?: Record<string, unknown> }).params?.['rule'];
  return typeof regle === 'string' ? regle : undefined;
}

function extractParams(
  issue: z.core.$ZodIssue,
): Record<string, string | number | boolean> | undefined {
  const params: Record<string, string | number | boolean> = {};
  const source = issue as unknown as Record<string, unknown>;
  for (const key of ['minimum', 'maximum', 'expected', 'origin', 'format'] as const) {
    const candidate = source[key];
    if (
      typeof candidate === 'string' ||
      typeof candidate === 'number' ||
      typeof candidate === 'boolean'
    ) {
      params[key] = candidate;
    }
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/** Raccourci de lecture dans les contrôleurs : `@Body(zodPipe(schema))`. */
export function zodPipe<TSchema extends z.ZodType>(schema: TSchema): ZodValidationPipe<TSchema> {
  return new ZodValidationPipe(schema);
}
