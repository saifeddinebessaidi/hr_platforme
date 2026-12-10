'use client';

import {
  MOTIF_REJET_CHANGEMENT_MIN,
  REFUS_CHANGEMENT,
  type ChangementDossier,
  type LigneChangement,
  type ReponseChangementEnAttente,
} from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, useRessource, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';

/**
 * Changements structurants à quatre yeux.
 *
 * Poste, département, site, grade et manager ne s'appliquent qu'une fois
 * approuvés par **un autre compte** que celui qui les a demandés. Ce fichier
 * porte les deux faces de l'écran : le **bandeau** du dossier (ce qui attend,
 * et le retrait pour son auteur) et la **file** des approbateurs.
 *
 * L'écran ne décide rien : `actions` vient du serveur avec sa raison
 * (`HRP-069`) — le bouton « Approuver » n'est pas rendu au demandeur, et la
 * phrase qui dit pourquoi l'est.
 */

const REGLES_CHANGEMENT = new Set<string>(Object.values(REFUS_CHANGEMENT));

/**
 * Le refus d'un changement, en phrase — ou `null` si ce n'en est pas un.
 * Ces refus portent `field: 'statut'` : ce n'est pas une case qu'on corrige,
 * ils vont en bandeau.
 */
export function messageChangement(cause: unknown, t: Traduire): string | null {
  if (!(cause instanceof ApiError)) return null;
  const regle = cause.details?.find((detail) => REGLES_CHANGEMENT.has(detail.rule))?.rule;
  return regle ? t(`erreurs.${regle}`) : null;
}

/** « poste et département » — les champs partis à l'approbation. */
export function champsEnAttente(changement: ChangementDossier, t: Traduire): string {
  return changement.lignes.map((ligne) => t(`champs.${ligne.champ}`)).join(', ');
}

function Lignes({ lignes }: { lignes: readonly LigneChangement[] }): React.JSX.Element {
  const t = useTranslations('changementsDossier');
  return (
    <ul className="space-y-1 text-sm">
      {lignes.map((ligne) => (
        <li key={ligne.champ}>
          {t('ligne', {
            champ: t(`champs.${ligne.champ}`),
            avant: ligne.avant ?? t('aucuneValeur'),
            apres: ligne.apres ?? t('aucuneValeur'),
          })}
        </li>
      ))}
    </ul>
  );
}

function Contexte({ changement }: { changement: ChangementDossier }): React.JSX.Element {
  const t = useTranslations('changementsDossier');
  return (
    <div className="text-muted-foreground space-y-0.5 text-xs">
      <p>
        {t('demandePar', {
          nom: changement.demandeur.nom ?? t('demandeurInconnu'),
          date: formatDate(changement.creeLe),
        })}
      </p>
      {changement.dateEffet ? (
        <p>{t('dateEffet', { date: formatDate(changement.dateEffet) })}</p>
      ) : null}
      {changement.motifDemande ? <p>{t('motifDemande', { motif: changement.motifDemande })}</p> : null}
    </div>
  );
}

/**
 * Le bandeau du dossier : ce qui attend, en clair, **avant** qu'un second
 * gestionnaire ne saisisse le même déménagement sans le savoir.
 */
export function ChangementEnAttente({
  employeId,
  version = 0,
  onRetire,
}: {
  employeId: string;
  version?: number;
  onRetire?: () => void;
}): React.JSX.Element | null {
  const t = useTranslations('changementsDossier');
  const tErreurs = useTranslations('erreurs');
  const [local, setLocal] = React.useState(0);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);
  const etat = useRessource<ReponseChangementEnAttente>(
    `/employes/${employeId}/changement`,
    version + local,
  );

  const changement = etat.valeur?.changement ?? null;
  if (etat.chargement || changement === null) return null;

  async function retirer(id: string): Promise<void> {
    setEnCours(true);
    setErreur(null);
    try {
      await apiFetch(`/employes/changements/${id}/annuler`, { method: 'POST', body: {} });
      setLocal((n) => n + 1);
      onRetire?.();
    } catch (cause) {
      setErreur(messageChangement(cause, t) ?? tErreurs('INTERNAL_ERROR'));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <section
      aria-labelledby="changement-en-attente-titre"
      className="border-border bg-muted/40 space-y-2 rounded-md border px-4 py-3"
    >
      <h2 id="changement-en-attente-titre" className="text-sm font-semibold">
        {t('bandeau.titre')}
      </h2>
      <p className="text-muted-foreground text-xs">{t('bandeau.explication')}</p>
      <Lignes lignes={changement.lignes} />
      <Contexte changement={changement} />
      {erreur ? (
        <p role="alert" className="text-destructive-on-surface text-sm">
          {erreur}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {changement.actions.annuler ? (
          <Button
            variant="outline"
            size="sm"
            disabled={enCours}
            onClick={() => void retirer(changement.id)}
          >
            {t('actions.retirer')}
          </Button>
        ) : null}
        {changement.actions.decider ? (
          <Button variant="outline" size="sm" asChild>
            <Link href="/employes/changements">{t('actions.ouvrirFile')}</Link>
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/** La file des approbateurs — écran `/employes/changements`. */
export function FileChangements(): React.JSX.Element {
  const t = useTranslations('changementsDossier');
  const tErreurs = useTranslations('erreurs');
  const [version, setVersion] = React.useState(0);
  const [succes, setSucces] = React.useState<string | null>(null);
  const file = useListe<ChangementDossier>('/employes/changements', version);

  if (file.chargement) return <p role="status">{t('chargement')}</p>;
  if (file.erreur) return <p role="alert">{tErreurs(file.erreur)}</p>;

  return (
    <div className="space-y-4">
      {succes ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {succes}
        </p>
      ) : null}
      {file.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('vide')}</p>
      ) : (
        <ul className="space-y-3">
          {file.items.map((changement) => (
            <li key={changement.id}>
              <CarteChangement
                changement={changement}
                onTranche={(message) => {
                  setSucces(message);
                  setVersion((n) => n + 1);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CarteChangement({
  changement,
  onTranche,
}: {
  changement: ChangementDossier;
  onTranche: (message: string) => void;
}): React.JSX.Element {
  const t = useTranslations('changementsDossier');
  const tErreurs = useTranslations('erreurs');
  const [rejet, setRejet] = React.useState(false);
  const [motif, setMotif] = React.useState('');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const nom = `${changement.employe.prenom} ${changement.employe.nom}`;
  const titreId = `changement-${changement.id}`;
  const motifPret = motif.trim().length >= MOTIF_REJET_CHANGEMENT_MIN;

  async function trancher(geste: 'approuver' | 'rejeter'): Promise<void> {
    setEnCours(true);
    setErreur(null);
    try {
      await apiFetch(`/employes/changements/${changement.id}/${geste}`, {
        method: 'POST',
        body: geste === 'rejeter' ? { motif: motif.trim() } : {},
      });
      onTranche(t(geste === 'approuver' ? 'succes.approuvee' : 'succes.rejetee'));
    } catch (cause) {
      setErreur(
        messageChangement(cause, t) ??
          (cause instanceof ApiError ? tErreurs(cause.code) : tErreurs('INTERNAL_ERROR')),
      );
    } finally {
      setEnCours(false);
    }
  }

  return (
    <article
      aria-labelledby={titreId}
      className="border-border space-y-2 rounded-md border px-4 py-3"
    >
      <h2 id={titreId} className="text-sm font-semibold">
        <Link
          href={`/employes/${changement.employe.id}`}
          className="underline-offset-4 hover:underline"
          aria-label={t('actions.ouvrirDossier', { nom })}
        >
          {nom}
        </Link>{' '}
        <span className="text-muted-foreground font-normal">{changement.employe.matricule}</span>
      </h2>
      <Lignes lignes={changement.lignes} />
      <Contexte changement={changement} />

      {erreur ? (
        <p role="alert" className="text-destructive-on-surface text-sm">
          {erreur}
        </p>
      ) : null}

      {changement.actions.motif === 'PROPRE_DEMANDE' ? (
        <p className="text-sm">{t('propreDemande')}</p>
      ) : null}

      {changement.actions.decider && !rejet ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={enCours} onClick={() => void trancher('approuver')}>
            {t('actions.approuver')}
          </Button>
          <Button variant="outline" size="sm" disabled={enCours} onClick={() => setRejet(true)}>
            {t('actions.rejeter')}
          </Button>
        </div>
      ) : null}

      {changement.actions.decider && rejet ? (
        <form
          className="space-y-2"
          onSubmit={(evenement) => {
            evenement.preventDefault();
            if (motifPret) void trancher('rejeter');
          }}
        >
          <FormField
            id={`motif-${changement.id}`}
            label={t('motifRejet')}
            hint={t('motifRejetAide', { min: MOTIF_REJET_CHANGEMENT_MIN })}
            required
          >
            <textarea
              id={`motif-${changement.id}`}
              rows={3}
              className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
              value={motif}
              onChange={(evenement) => setMotif(evenement.target.value)}
            />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="destructive" disabled={!motifPret || enCours}>
              {t('actions.confirmerRejet')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRejet(false)}>
              {t('actions.annulerRejet')}
            </Button>
          </div>
        </form>
      ) : null}
    </article>
  );
}
