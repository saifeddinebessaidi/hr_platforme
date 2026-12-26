'use client';

import { PERMISSIONS, cleLibelle, type GradeFiche } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ChampCode } from '@/components/common/champ-code';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { FormField } from '@/components/common/form-field';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { SelecteurAjout } from '@/components/common/selecteur-ajout';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { BadgeStatut } from '@/components/ui/badge';
import { cheminListe, useActions, useListe } from './commun';
import { BandeauActions, BoutonsDeLigne } from './elements';
import { GRADES_PROPOSES } from './suggestions';

/**
 * Onglet « Grades » de l'écran `CFG-SET-001` (HRP-034).
 *
 * La **fourchette salariale ne s'affiche qu'à qui a le droit de lire un
 * salaire** : l'API la masque déjà à la lecture (`HRP-033`), et l'écran ne
 * montre pas un champ vide qu'on prendrait pour « aucune fourchette
 * définie ». La colonne disparaît plutôt que de mentir.
 */

interface Saisie {
  nom: string;
  niveau: string;
  salaireMin: string;
  salaireMax: string;
}

const VIDE: Saisie = { nom: '', niveau: '', salaireMin: '', salaireMax: '' };

export function OngletGrades({
  peutConfigurer,
  inclureArchives,
}: {
  peutConfigurer: boolean;
  inclureArchives: boolean;
}): React.JSX.Element {
  const t = useTranslations('parametres');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutLireSalaire = permissions.has(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);
  const { chargement, items, erreur } = useListe<GradeFiche>(
    cheminListe('grades', inclureArchives),
    version,
  );
  const actions = useActions(recharger, t, tErreurs);

  const [edition, setEdition] = React.useState<{ grade: GradeFiche | null; saisie: Saisie } | null>(
    null,
  );

  const pris = new Set(items.map((grade) => cleLibelle(grade.nom)));
  const poserNom = (nom: string): void =>
    setEdition((p) => (p ? { ...p, saisie: { ...p.saisie, nom } } : p));

  async function enregistrer(): Promise<void> {
    if (!edition) return;
    const { grade, saisie } = edition;

    const fourchette = peutLireSalaire
      ? {
          ...(saisie.salaireMin.trim().length > 0 ? { salaireMin: saisie.salaireMin.trim() } : {}),
          ...(saisie.salaireMax.trim().length > 0 ? { salaireMax: saisie.salaireMax.trim() } : {}),
        }
      : {};

    const corps = {
      nom: saisie.nom,
      // À la création, le rang suit le plus haut : le serveur l'attribue.
      ...(grade ? { niveau: Number(saisie.niveau) } : {}),
      ...fourchette,
    };

    const ok = await actions.agir(
      () =>
        apiFetch(grade ? `/grades/${grade.id}` : '/grades', {
          method: grade ? 'PATCH' : 'POST',
          body: corps,
        }),
      grade ? t('succes.modifie') : t('succes.cree'),
    );

    if (ok) setEdition(null);
  }

  const changerStatut = (grade: GradeFiche, statut: 'ACTIVE' | 'ARCHIVED') =>
    actions.agir(
      () => apiFetch(`/grades/${grade.id}/statut`, { method: 'PATCH', body: { statut } }),
      statut === 'ARCHIVED' ? t('succes.archive') : t('succes.reactive'),
    );

  const supprimer = (grade: GradeFiche) =>
    actions.agir(() => apiFetch(`/grades/${grade.id}`, { method: 'DELETE' }), t('succes.supprime'));

  const colonnes: readonly DataTableColumn<GradeFiche>[] = [
    { key: 'niveau', header: t('colonnes.niveau'), align: 'right', cell: (ligne) => ligne.niveau },
    { key: 'code', header: t('colonnes.code'), cell: (ligne) => ligne.code },
    { key: 'nom', header: t('colonnes.nom'), cell: (ligne) => ligne.nom },
    ...(peutLireSalaire
      ? [
          {
            key: 'fourchette',
            header: t('colonnes.fourchette'),
            cell: (ligne: GradeFiche) =>
              ligne.salaireMin === null && ligne.salaireMax === null
                ? t('grades.sansFourchette')
                : t('grades.fourchette', {
                    min: ligne.salaireMin ?? '—',
                    max: ligne.salaireMax ?? '—',
                  }),
          },
        ]
      : []),
    {
      key: 'statut',
      header: t('colonnes.statut'),
      cell: (ligne) => (
        <BadgeStatut statut={ligne.statut}>
          {t(`statuts.${ligne.statut.toLowerCase()}`)}
        </BadgeStatut>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {peutConfigurer ? (
        <div className="flex justify-end">
          <Button type="button" onClick={() => setEdition({ grade: null, saisie: VIDE })}>
            {t('grades.ajouter')}
          </Button>
        </div>
      ) : null}

      {/*
        Le bandeau se tait pendant qu'une boîte de dialogue est ouverte : la
        boîte est modale, et un message rendu derrière elle est invisible —
        et retiré de l'arbre d'accessibilité par-dessus le marché.
      */}
      <BandeauActions erreur={edition ? null : actions.erreur} succes={actions.succes} />

      <DataTable
        columns={colonnes}
        rows={items}
        rowKey={(ligne) => ligne.id}
        caption={t('grades.legende')}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={recharger}
        emptyDescription={t('grades.aucun')}
        {...(peutConfigurer
          ? {
              rowActions: (ligne: GradeFiche) => (
                <BoutonsDeLigne
                  statut={ligne.statut}
                  enCours={actions.enCours}
                  nom={ligne.nom}
                  onModifier={() =>
                    setEdition({
                      grade: ligne,
                      saisie: {
                        nom: ligne.nom,
                        niveau: String(ligne.niveau),
                        salaireMin: ligne.salaireMin ?? '',
                        salaireMax: ligne.salaireMax ?? '',
                      },
                    })
                  }
                  onArchiver={() => void changerStatut(ligne, 'ARCHIVED')}
                  onReactiver={() => void changerStatut(ligne, 'ACTIVE')}
                  onSupprimer={() => void supprimer(ligne)}
                />
              ),
            }
          : {})}
      />

      <Dialog open={edition !== null} onOpenChange={(ouvert) => !ouvert && setEdition(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>
              {edition?.grade ? t('grades.titreEdition') : t('grades.titreCreation')}
            </DialogTitle>
            <DialogDescription>{t('grades.description')}</DialogDescription>
          </DialogHeader>

          <BandeauActions erreur={actions.erreur} succes={null} />

          <div className="space-y-3">
            <ChampCode
              key={edition?.grade?.id ?? 'nouveau'}
              id="grade-code"
              chemin="/grades/prochain-code"
              valeur={edition?.grade?.code}
            />

            <FormField id="grade-nom" label={t('champs.grade')} required>
              <SelecteurAjout
                value={edition?.saisie.nom ?? ''}
                options={GRADES_PROPOSES.filter((nom) => !pris.has(cleLibelle(nom))).map((nom) => ({
                  value: nom,
                  label: nom,
                }))}
                dejaPris={items.map((grade) => grade.nom)}
                libelleAjouter={t('grades.autre')}
                onChange={poserNom}
                onAjouter={poserNom}
              />
            </FormField>

            {edition?.grade ? (
              <FormField
                id="grade-niveau"
                label={t('champs.niveau')}
                hint={t('champs.aideNiveau')}
                required
              >
                <Input
                  type="number"
                  min={1}
                  max={999}
                  value={edition?.saisie.niveau ?? ''}
                  onChange={(evenement) =>
                    setEdition((p) =>
                      p ? { ...p, saisie: { ...p.saisie, niveau: evenement.target.value } } : p,
                    )
                  }
                />
              </FormField>
            ) : null}

            {peutLireSalaire ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField
                  id="grade-salaire-min"
                  label={t('champs.salaireMin')}
                  hint={t('champs.aideMontant')}
                >
                  <Input
                    inputMode="decimal"
                    value={edition?.saisie.salaireMin ?? ''}
                    onChange={(evenement) =>
                      setEdition((p) =>
                        p
                          ? { ...p, saisie: { ...p.saisie, salaireMin: evenement.target.value } }
                          : p,
                      )
                    }
                  />
                </FormField>

                <FormField id="grade-salaire-max" label={t('champs.salaireMax')}>
                  <Input
                    inputMode="decimal"
                    value={edition?.saisie.salaireMax ?? ''}
                    onChange={(evenement) =>
                      setEdition((p) =>
                        p
                          ? { ...p, saisie: { ...p.saisie, salaireMax: evenement.target.value } }
                          : p,
                      )
                    }
                  />
                </FormField>
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEdition(null)}>
              {t('dialogue.annuler')}
            </Button>
            <Button type="button" disabled={actions.enCours} onClick={() => void enregistrer()}>
              {t('dialogue.enregistrer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
