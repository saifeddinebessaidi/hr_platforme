'use client';

import { forgotPasswordSchema } from '@hrp/shared';
import { MailCheck, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';

/**
 * Demande de réinitialisation, écran `PLT-LOG-001` (HRP-014, CA-1).
 *
 * **Le message de confirmation est le même dans tous les cas** — adresse
 * connue ou non, compte désactivé, quota de demandes atteint. C'est voulu : ce
 * formulaire ne demande aucun mot de passe, et une confirmation qui varierait
 * en ferait l'outil d'énumération des salariés d'une entreprise.
 *
 * Il est donc formulé au conditionnel : « si un compte existe pour cette
 * adresse ». Dire « un courriel vous a été envoyé » serait un mensonge pour
 * une adresse inconnue, et un aveu pour une adresse connue.
 */
export function FormulaireMotDePasseOublie(): React.JSX.Element {
  const t = useTranslations('motDePasseOublie');
  const tConnexion = useTranslations('connexion');
  const tErreurs = useTranslations('erreurs');

  const [entreprise, setEntreprise] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [erreurChamp, setErreurChamp] = React.useState<string | null>(null);
  const [envoye, setEnvoye] = React.useState(false);
  const [enCours, setEnCours] = React.useState(false);

  async function soumettre(evenement: React.FormEvent<HTMLFormElement>): Promise<void> {
    evenement.preventDefault();
    setErreur(null);
    setErreurChamp(null);

    const saisie = forgotPasswordSchema.safeParse({
      ...(entreprise.trim() ? { entreprise: entreprise.trim() } : {}),
      email: email.trim(),
    });

    if (!saisie.success) {
      setErreurChamp(tConnexion('erreurAdresse'));
      return;
    }

    setEnCours(true);
    try {
      await apiFetch<void>('/auth/password/forgot', { method: 'POST', body: saisie.data });
      setEnvoye(true);
    } catch (cause) {
      // Seule une panne d'acheminement se signale : l'API répond 204 dans tous
      // les cas métier, précisément pour ne rien révéler.
      setErreur(
        cause instanceof ApiError && cause.code === RESEAU
          ? tErreurs('RESEAU')
          : tErreurs('INTERNAL_ERROR'),
      );
    } finally {
      setEnCours(false);
    }
  }

  if (envoye) {
    return (
      <div
        role="status"
        className="bg-success-surface text-success-on-surface border-success/40 flex gap-3 rounded-md border px-4 py-3 text-sm"
      >
        <MailCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <div className="space-y-1">
          <p className="font-medium">{t('confirmationTitre')}</p>
          <p>{t('confirmationDescription')}</p>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={soumettre} noValidate className="space-y-4">
      {erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreur}
        </p>
      ) : null}

      <FormField
        id="entreprise"
        label={tConnexion('entreprise')}
        hint={tConnexion('entrepriseAide')}
      >
        <Input
          name="entreprise"
          autoComplete="organization"
          value={entreprise}
          onChange={(evenement) => setEntreprise(evenement.target.value)}
          disabled={enCours}
        />
      </FormField>

      <FormField id="email" label={tConnexion('adresse')} required error={erreurChamp ?? undefined}>
        <Input
          name="email"
          type="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(evenement) => setEmail(evenement.target.value)}
          disabled={enCours}
        />
      </FormField>

      <Button type="submit" className="w-full" disabled={enCours}>
        <Send aria-hidden="true" />
        {enCours ? t('envoiEnCours') : t('envoyer')}
      </Button>
    </form>
  );
}
