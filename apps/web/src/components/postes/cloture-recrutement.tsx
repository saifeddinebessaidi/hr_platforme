'use client';

import {
  MODES_POURVOI,
  PERMISSIONS,
  type DemandePosteFiche,
  type EmployeFiche,
  type ModePourvoi,
  type Paginated,
  type PreRemplissageEmploye,
} from '@hrp/shared';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { messageGeneral } from './refus';

/**
 * Clôture d'un recrutement — `HRP-115` (`EXI-POS-07`, `RG-POS-04`).
 *
 * Quatre décisions portent ce bloc.
 *
 * **Le mode est choisi, jamais déduit** (`CA-2`) : « recrutement interne » et
 * « recrutement externe » sont deux boutons radio, et non la conséquence
 * d'avoir rempli ou laissé vide un champ de recherche. Déduire aurait fait
 * d'un champ oublié une embauche, c'est-à-dire un second dossier pour celui
 * qu'on vient de promouvoir (`HRP-036` : une réembauche est un nouveau
 * dossier, jamais une résurrection).
 *
 * **Cet écran ne crée aucun dossier** (`CA-1`) : il clôt le poste, puis
 * **conduit** vers `EMP-PRO-002` pré-rempli. Un formulaire d'embauche greffé
 * ici aurait été un second chemin de création, qui aurait fini par ne pas
 * instancier la checklist d'intégration ni tenir l'historique professionnel
 * (`HRP-039`, `HRP-055` — et c'est pourquoi `CA-4` n'a pas une ligne à lui).
 *
 * **Les gestes viennent du serveur avec leur raison** (`HRP-069`) : `actions`
 * dit si le poste se pourvoit encore, et une règle rejouée ici serait la
 * première lue et la seconde à décider (`HRP-070`).
 *
 * **Aucun champ de candidat externe** (`RG-POS-04`) : la personne recrutée en
 * externe n'est ni nommée ni décrite ici — elle le sera sur son dossier, le
 * jour où il existe. Seul le mode voyage.
 */
export function ClotureRecrutement({
  demandeId,
  onChange,
}: {
  demandeId: string;
  onChange?: () => void;
}): React.JSX.Element | null {
  const t = useTranslations('cloture');
  // Les refus se traduisent par la table du domaine, **une seule** : une
  // seconde aurait fini par ne pas nommer les mêmes codes (`HRP-107`).
  const tDemande = useTranslations('demandesPoste');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();
  const permissions = usePermissions();

  const [version, setVersion] = React.useState(0);
  const fiche = useRessource<DemandePosteFiche>(`/postes/demandes/${demandeId}`, version);

  const [mode, setMode] = React.useState<ModePourvoi>('INTERNE');
  const [recherche, setRecherche] = React.useState('');
  const [choisi, setChoisi] = React.useState<{ id: string; nom: string } | null>(null);
  const [commentaire, setCommentaire] = React.useState('');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  // L'annuaire : le **seul chemin de recherche de personnes** du produit
  // (`HRP-051`, `HRP-107`), jamais un menu déroulant de mille lignes.
  const candidats = useRessource<Paginated<EmployeFiche>>(
    mode === 'INTERNE' && recherche.trim().length >= 2
      ? `/annuaire?recherche=${encodeURIComponent(recherche.trim())}`
      : null,
    0,
  );

  if (!permissions.has(PERMISSIONS.POSTES_DEMANDE_GERER)) return null;
  if (fiche.erreur) return <p role="alert">{tErreurs(fiche.erreur)}</p>;
  if (!fiche.valeur) return null;

  const peutPourvoir = fiche.valeur.actions.includes('pourvoir');
  if (!peutPourvoir) return null;

  async function pourvoir(): Promise<void> {
    setEnCours(true);
    setErreur(null);
    try {
      const pre = await apiFetch<PreRemplissageEmploye>(`/postes/demandes/${demandeId}/pourvoir`, {
        method: 'POST',
        body: {
          mode,
          ...(mode === 'INTERNE' && choisi ? { employeId: choisi.id } : {}),
          ...(commentaire.trim().length > 0 ? { commentaire: commentaire.trim() } : {}),
        },
      });
      setVersion((n) => n + 1);
      onChange?.();
      /*
       * `CA-1` — on **conduit** vers la création, on ne la fait pas. Une
       * mobilité, elle, ne crée rien : le dossier existe, et c'est sa fiche
       * qu'on ouvre pour y porter le nouveau poste (`HRP-043`).
       */
      if (pre.suite === 'CREATION_EMPLOYE') {
        router.push(`/employes/nouveau?demandePosteId=${demandeId}`);
      } else if (pre.employeRecrute) {
        router.push(`/employes/${pre.employeRecrute.id}/modifier`);
      }
    } catch (cause) {
      setErreur(messageGeneral(cause, tDemande, tErreurs));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <section aria-labelledby="cloture-recrutement" className="space-y-4">
      <h2 id="cloture-recrutement" className="text-lg font-semibold">
        {t('titre')}
      </h2>
      <p className="text-muted-foreground text-sm">{t('explication')}</p>

      {erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreur}
        </p>
      ) : null}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('mode')}</legend>
        {MODES_POURVOI.map((valeur) => (
          <label key={valeur} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="mode-pourvoi"
              value={valeur}
              checked={mode === valeur}
              onChange={() => {
                setMode(valeur);
                setChoisi(null);
              }}
            />
            {t(`modes.${valeur.toLowerCase()}`)}
          </label>
        ))}
      </fieldset>

      {mode === 'INTERNE' ? (
        <FormField id="recrute" label={t('recrute')} required>
          {choisi ? (
            <p className="flex items-center gap-2 text-sm">
              <span>{choisi.nom}</span>
              <Button type="button" variant="ghost" onClick={() => setChoisi(null)}>
                {t('changer')}
              </Button>
            </p>
          ) : (
            <>
              <Input
                value={recherche}
                onChange={(evenement) => setRecherche(evenement.target.value)}
                placeholder={t('rechercher')}
              />
              <ul className="mt-2 space-y-1">
                {(candidats.valeur?.items ?? []).map((candidat) => (
                  <li key={candidat.id}>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() =>
                        setChoisi({
                          id: candidat.id,
                          nom: `${candidat.prenom} ${candidat.nom}`,
                        })
                      }
                    >
                      {t('candidat', {
                        nom: `${candidat.prenom} ${candidat.nom}`,
                        poste: candidat.poste,
                      })}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </FormField>
      ) : (
        /*
         * `RG-POS-04` — rien à saisir sur la personne recrutée. L'écran le
         * **dit** plutôt que de laisser croire à un formulaire manquant
         * (`HRP-069`).
         */
        <p className="text-muted-foreground text-sm">{t('externeExplication')}</p>
      )}

      <FormField id="commentaire-pourvoi" label={t('commentaire')}>
        <Input
          value={commentaire}
          onChange={(evenement) => setCommentaire(evenement.target.value)}
        />
      </FormField>

      <Button
        type="button"
        onClick={() => void pourvoir()}
        disabled={enCours || (mode === 'INTERNE' && choisi === null)}
      >
        {t('pourvoir')}
      </Button>
    </section>
  );
}
