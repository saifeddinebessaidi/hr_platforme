'use client';

import {
  scopeRequiresReference,
  type DepartementFiche,
  type RoleAttribuable,
  type Scope,
  type SiteFiche,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';

export interface RoleChoisi {
  code: string;
  scope: Scope;
  /** Département ou site, pour les portées qui en exigent un. */
  scopeRef: string | null;
}

/** Une portée « un département » sans département serait refusée par le serveur. */
export function rolesComplets(roles: readonly RoleChoisi[]): boolean {
  return roles.every((role) => !scopeRequiresReference(role.scope) || role.scopeRef !== null);
}

/**
 * Choix des rôles d'un compte, partagé par l'invitation et la modification.
 *
 * Un même rôle peut porter plusieurs périmètres — un chargé RH de deux
 * départements : chaque attribution garde sa ligne, aucune n'est perdue à
 * l'enregistrement, qui envoie le jeu entier (`HRP-024`).
 */
export function ChoixRoles({
  attribuables,
  libelle,
  valeur,
  references,
  onChange,
}: {
  attribuables: readonly RoleAttribuable[];
  libelle: (code: string) => string;
  valeur: readonly RoleChoisi[];
  references: { departements: readonly DepartementFiche[]; sites: readonly SiteFiche[] };
  onChange: (roles: readonly RoleChoisi[]) => void;
}): React.JSX.Element {
  const t = useTranslations('utilisateurs');

  const remplacer = (rang: number, role: RoleChoisi): void =>
    onChange(valeur.map((courant, index) => (index === rang ? role : courant)));

  return (
    <div className="max-h-80 space-y-3 overflow-y-auto">
      {attribuables.map((role) => {
        const nom = libelle(role.code);
        const lignes = valeur
          .map((choisi, rang) => ({ choisi, rang }))
          .filter(({ choisi }) => choisi.code === role.code);
        const nouvelle: RoleChoisi = {
          code: role.code,
          scope: role.porteeParDefaut,
          scopeRef: null,
        };

        return (
          <div key={role.code} className="space-y-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={lignes.length > 0}
                onChange={(evenement) =>
                  onChange(
                    evenement.target.checked
                      ? [...valeur, nouvelle]
                      : valeur.filter((choisi) => choisi.code !== role.code),
                  )
                }
              />
              {nom}
            </label>

            {lignes.map(({ choisi, rang }) => {
              const options =
                choisi.scope === 'DEPARTEMENT' ? references.departements : references.sites;
              const exige = scopeRequiresReference(choisi.scope);
              if (role.porteesAutorisees.length < 2 && !exige) return null;

              return (
                <div key={rang} className="flex flex-wrap items-center gap-2 pl-6">
                  {role.porteesAutorisees.length > 1 ? (
                    <Select
                      aria-label={t('dialogue.portee', { role: nom })}
                      className="w-auto"
                      value={choisi.scope}
                      onChange={(evenement) =>
                        remplacer(rang, {
                          code: role.code,
                          scope: evenement.target.value as Scope,
                          scopeRef: null,
                        })
                      }
                    >
                      {role.porteesAutorisees.map((scope) => (
                        <option key={scope} value={scope}>
                          {t(`portees.${scope.toLowerCase()}`)}
                        </option>
                      ))}
                    </Select>
                  ) : null}

                  {exige ? (
                    <Select
                      aria-label={t('dialogue.reference', { role: nom })}
                      className="w-auto"
                      value={choisi.scopeRef ?? ''}
                      onChange={(evenement) =>
                        remplacer(rang, { ...choisi, scopeRef: evenement.target.value || null })
                      }
                    >
                      <option value="">{t('dialogue.choisir')}</option>
                      {options.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.nom}
                        </option>
                      ))}
                    </Select>
                  ) : null}

                  {lignes.length > 1 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onChange(valeur.filter((_, index) => index !== rang))}
                    >
                      {t('dialogue.retirerPerimetre')}
                    </Button>
                  ) : null}
                </div>
              );
            })}

            {lignes.some(({ choisi }) => scopeRequiresReference(choisi.scope)) ? (
              <Button
                variant="link"
                size="sm"
                className="ml-6 px-0"
                onClick={() =>
                  onChange([
                    ...valeur,
                    {
                      ...nouvelle,
                      scope: lignes.at(-1)?.choisi.scope ?? role.porteeParDefaut,
                    },
                  ])
                }
              >
                {t('dialogue.ajouterPerimetre')}
              </Button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
