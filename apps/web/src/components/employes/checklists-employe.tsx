'use client';

import { PERMISSIONS, type ChecklistFiche, type TacheFiche, type TypeChecklist } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { apiFetch } from '@/lib/api';
import { dateFr } from '@/lib/format';

/**
 * Écran `EMP-LIF-001` — checklists d'intégration et de départ (HRP-055).
 *
 * **Tout est visible, tout n'est pas cochable** (`CA-5`) : une checklist qui
 * ne montrerait que ses propres tâches ne dirait pas où en est l'intégration,
 * qui est la question qu'elle sert à poser. C'est le **serveur** qui décide
 * de `cochable`, tâche par tâche ; l'écran s'y range sans recalculer la règle
 * — un second calcul finirait par ne plus dire la même chose, et le refus
 * arriverait en 403 après coup.
 *
 * Le **retard est dérivé** par le serveur lui aussi : une case calculée ici
 * dépendrait de l'horloge du poste, et deux personnes verraient deux listes
 * différentes le même jour.
 */
export function ChecklistsEmploye({ employeId }: { employeId: string }): React.JSX.Element {
  const t = useTranslations('employes');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();

  const [version, setVersion] = React.useState(0);
  const [enCours, setEnCours] = React.useState<string | null>(null);
  const [refus, setRefus] = React.useState<string | null>(null);

  const listes = useRessource<ChecklistFiche[]>(`/employes/${employeId}/checklists`, version);
  const peutCocher = permissions.has(PERMISSIONS.EMPLOYES_CHECKLIST_COCHER);

  const basculer = async (tache: TacheFiche): Promise<void> => {
    setEnCours(tache.id);
    setRefus(null);
    try {
      await apiFetch(`/checklists/taches/${tache.id}`, {
        method: 'PATCH',
        body: { faite: tache.statut !== 'FAITE' },
      });
      // Rechargée plutôt que modifiée sur place : cocher la dernière tâche
      // clôt la checklist (`CA-6`), et l'écran doit le montrer.
      setVersion((precedent) => precedent + 1);
    } catch {
      setRefus(tache.id);
    } finally {
      setEnCours(null);
    }
  };

  if (listes.chargement) return <p role="status">{t('checklists.chargement')}</p>;
  if (listes.erreur) return <p role="alert">{tErreurs('INTERNAL_ERROR')}</p>;

  const checklists = listes.valeur ?? [];
  if (checklists.length === 0) return <p>{t('checklists.aucune')}</p>;

  return (
    <div className="space-y-8">
      {checklists.map((checklist) => (
        <section key={checklist.id} className="space-y-3">
          <header className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-lg font-semibold">
              {t(`checklists.type.${checklist.type.toLowerCase() as Lowercase<TypeChecklist>}`)}
            </h3>
            <p className="text-muted-foreground text-sm">
              {t('checklists.reference', { date: dateFr(checklist.dateReference) })}
            </p>
            <p className="text-sm font-medium">
              {t(`checklists.statut.${checklist.statut === 'TERMINEE' ? 'terminee' : 'enCours'}`)}
            </p>
          </header>

          <ul className="space-y-2">
            {checklist.taches.map((tache) => (
              <li
                key={tache.id}
                className="border-border flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm"
              >
                <input
                  type="checkbox"
                  id={`tache-${tache.id}`}
                  checked={tache.statut === 'FAITE'}
                  // Le serveur a tranché : ni la permission seule, ni la
                  // relation seule ne suffisent à le redire ici.
                  disabled={!peutCocher || !tache.cochable || enCours === tache.id}
                  onChange={() => void basculer(tache)}
                  className="size-4"
                />
                <label htmlFor={`tache-${tache.id}`} className="min-w-0 flex-1">
                  {tache.libelle}
                </label>

                <span className="text-muted-foreground">
                  {tache.responsableNom ?? t('checklists.sansResponsable')}
                </span>
                <span className="text-muted-foreground">
                  {t('checklists.echeance', { date: dateFr(tache.echeance) })}
                </span>

                {/*
                  `CA-3` — le retard se dit par un mot, pas par une couleur
                  seule : la même exigence d'accessibilité que l'organigramme.
                */}
                {tache.enRetard ? (
                  <span className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-full border px-2 text-xs">
                    {t('checklists.enRetard')}
                  </span>
                ) : null}
                {tache.automatique ? (
                  <span className="text-muted-foreground border-border rounded-full border px-2 text-xs">
                    {t('checklists.automatique')}
                  </span>
                ) : null}
                {refus === tache.id ? (
                  <span role="alert" className="text-destructive text-xs">
                    {t('checklists.refus')}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
