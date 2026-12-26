'use client';

import {
  GARDE_DERNIER_ADMINISTRATEUR,
  GARDE_DERNIER_PROPRIETAIRE,
  REFUS_COMPTE_DESACTIVE,
  REFUS_SEUL_ADMINISTRATEUR,
  designerAdministrateurSchema,
  retirerAdministrateurSchema,
  type AdministrateurEntreprise,
} from '@hrp/shared';
import { UserPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useActionsAvec, useListe } from '@/components/common/ressources';
import { BadgeStatut } from '@/components/ui/badge';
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
import { ApiError, apiFetch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/**
 * Section « Administrateurs » de la fiche d'entreprise (console opérateur).
 *
 * L'éditeur y désigne **qui** administre son client, et ne voit que ces
 * comptes-là. Remplacer quelqu'un se fait en deux gestes — désigner le
 * nouveau, puis retirer l'ancien une fois l'invitation acceptée : le serveur
 * refuse de laisser l'entreprise sans administrateur actif.
 */
export function AdministrateursEntreprise({
  entrepriseId,
}: {
  entrepriseId: string;
}): React.JSX.Element {
  const t = useTranslations('console.administrateurs');
  const tStatuts = useTranslations('utilisateurs.statuts');
  const tRoles = useTranslations('roles');
  const tErreurs = useTranslations('erreurs');

  const chemin = `/console/entreprises/${entrepriseId}/administrateurs`;
  const [version, setVersion] = React.useState(0);
  const liste = useListe<AdministrateurEntreprise>(chemin, version);
  const [maintenant] = React.useState(() => Date.now());

  const [email, setEmail] = React.useState('');
  const [erreurSaisie, setErreurSaisie] = React.useState<string | null>(null);
  const [retrait, setRetrait] = React.useState<{
    compte: AdministrateurEntreprise;
    motif: string;
    erreur?: string;
  } | null>(null);

  const actions = useActionsAvec(
    () => setVersion((precedente) => precedente + 1),
    (cause) => {
      const regle = cause instanceof ApiError ? cause.details?.[0]?.rule : undefined;
      if (regle === REFUS_SEUL_ADMINISTRATEUR) return t('erreurs.seul');
      if (regle === GARDE_DERNIER_PROPRIETAIRE || regle === GARDE_DERNIER_ADMINISTRATEUR) {
        return t('erreurs.dernierActif');
      }
      if (regle === REFUS_COMPTE_DESACTIVE) return t('erreurs.desactive');
      if (regle === 'entreprise-en-bascule') return t('erreurs.enBascule');
      return tErreurs(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR');
    },
  );

  const designer = (adresse: string, message: string): Promise<boolean> =>
    actions.agir(() => apiFetch(chemin, { method: 'POST', body: { email: adresse } }), message);

  async function ajouter(evenement: React.FormEvent): Promise<void> {
    evenement.preventDefault();
    const saisie = designerAdministrateurSchema.safeParse({ email: email.trim().toLowerCase() });
    if (!saisie.success) {
      setErreurSaisie(t('erreurs.adresse'));
      return;
    }
    setErreurSaisie(null);
    if (await designer(saisie.data.email, t('succesDesigne', { email: saisie.data.email }))) {
      setEmail('');
    }
  }

  async function retirer(): Promise<void> {
    if (!retrait) return;
    const saisie = retirerAdministrateurSchema.safeParse({ motif: retrait.motif });
    if (!saisie.success) {
      setRetrait({ ...retrait, erreur: t('erreurs.motif') });
      return;
    }
    const { compte } = retrait;
    setRetrait(null);
    await actions.agir(
      () => apiFetch(`${chemin}/${compte.id}`, { method: 'DELETE', body: saisie.data }),
      t('succesRetire', { email: compte.email }),
    );
  }

  /** Où en est l'accès : jamais venu, invité, invitation périmée. */
  function acces(compte: AdministrateurEntreprise): string {
    if (compte.statut === 'INVITED') {
      if (!compte.invitationExpireLe) return t('aucuneInvitation');
      const date = formatDateTime(compte.invitationExpireLe);
      return Date.parse(compte.invitationExpireLe) > maintenant
        ? t('invitationValable', { date })
        : t('invitationExpiree', { date });
    }
    return compte.derniereConnexion
      ? t('derniereConnexion', { date: formatDateTime(compte.derniereConnexion) })
      : t('jamaisConnecte');
  }

  return (
    <section
      aria-labelledby="administrateurs"
      className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4"
    >
      <div className="space-y-1">
        <h2 id="administrateurs" className="text-base font-semibold">
          {t('titre')}
        </h2>
        <p className="text-muted-foreground text-sm">{t('description')}</p>
      </div>

      {actions.erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {actions.erreur}
        </p>
      ) : null}
      {actions.succes ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {actions.succes}
        </p>
      ) : null}

      {liste.erreur ? <p role="alert">{tErreurs(liste.erreur)}</p> : null}
      {liste.chargement ? <p role="status">{t('chargement')}</p> : null}
      {!liste.chargement && !liste.erreur && liste.items.length === 0 ? <p>{t('aucun')}</p> : null}

      {liste.items.length > 0 ? (
        <ul aria-label={t('titre')} className="divide-border divide-y">
          {liste.items.map((compte) => (
            <li key={compte.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 space-y-1 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <span className="break-all">{compte.email}</span>
                  <BadgeStatut statut={compte.statut}>
                    {tStatuts(compte.statut.toLowerCase())}
                  </BadgeStatut>
                </p>
                <p className="text-muted-foreground">
                  {compte.roles.map((code) => tRoles(code)).join(', ')} · {acces(compte)}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                {compte.statut === 'INVITED' ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={actions.enCours}
                    aria-label={t('renvoyerA', { email: compte.email })}
                    onClick={() =>
                      void designer(compte.email, t('succesRenvoi', { email: compte.email }))
                    }
                  >
                    {t('renvoyer')}
                  </Button>
                ) : null}
                {/* Entreprise d'avant : son premier compte n'est que Propriétaire. */}
                {compte.statut === 'ACTIVE' && compte.roles.length < 2 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={actions.enCours}
                    aria-label={t('completerPour', { email: compte.email })}
                    onClick={() =>
                      void designer(compte.email, t('succesDesigne', { email: compte.email }))
                    }
                  >
                    {t('completer')}
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={actions.enCours}
                  aria-label={t('retirerCompte', { email: compte.email })}
                  onClick={() => setRetrait({ compte, motif: '' })}
                >
                  {t('retirer')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      <form
        onSubmit={(evenement) => void ajouter(evenement)}
        noValidate
        className="flex flex-wrap items-start gap-3"
      >
        <FormField
          id="administrateur-email"
          label={t('email')}
          hint={t('aideEmail')}
          required
          error={erreurSaisie ?? undefined}
          className="w-full max-w-sm"
        >
          <Input
            type="email"
            autoComplete="off"
            value={email}
            onChange={(evenement) => setEmail(evenement.target.value)}
          />
        </FormField>
        <Button type="submit" className="sm:mt-6" disabled={actions.enCours}>
          <UserPlus aria-hidden="true" />
          {t('designer')}
        </Button>
      </form>

      <Dialog open={retrait !== null} onOpenChange={(ouvert) => !ouvert && setRetrait(null)}>
        <DialogContent closeLabel={t('annuler')}>
          <DialogHeader>
            <DialogTitle>{t('retraitTitre')}</DialogTitle>
            <DialogDescription>
              {t('retraitDescription', { email: retrait?.compte.email ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <FormField
            id="retrait-motif"
            label={t('motif')}
            hint={t('aideMotif')}
            required
            error={retrait?.erreur}
          >
            <Input
              value={retrait?.motif ?? ''}
              onChange={(evenement) => {
                if (retrait) setRetrait({ compte: retrait.compte, motif: evenement.target.value });
              }}
            />
          </FormField>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRetrait(null)}>
              {t('annuler')}
            </Button>
            <Button variant="destructive" disabled={actions.enCours} onClick={() => void retirer()}>
              {t('confirmerRetrait')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
