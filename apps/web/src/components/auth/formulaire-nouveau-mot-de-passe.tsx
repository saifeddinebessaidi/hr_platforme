'use client';

import { PASSWORD_MIN_LENGTH, resetPasswordSchema } from '@hrp/shared';
import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';

/**
 * Définition d'un nouveau mot de passe (HRP-014, CA-2, CA-3).
 *
 * L'API renvoie le même 409 pour un lien inconnu, expiré ou déjà servi. Cet
 * écran le traduit en une invitation à refaire la demande — c'est le seul
 * endroit où ce code a ce sens, et c'est pourquoi la phrase est ici et non
 * dans le dictionnaire générique des erreurs.
 */
export function FormulaireNouveauMotDePasse(): React.JSX.Element {
  const t = useTranslations('nouveauMotDePasse');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();
  const parametres = useSearchParams();
  const jeton = parametres.get('jeton') ?? '';

  const [motDePasse, setMotDePasse] = React.useState('');
  const [confirmation, setConfirmation] = React.useState('');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [erreursChamps, setErreursChamps] = React.useState<Record<string, string>>({});
  const [enCours, setEnCours] = React.useState(false);

  async function soumettre(evenement: React.FormEvent<HTMLFormElement>): Promise<void> {
    evenement.preventDefault();
    setErreur(null);
    setErreursChamps({});

    if (motDePasse !== confirmation) {
      setErreursChamps({ confirmation: t('erreurConfirmation') });
      return;
    }

    const saisie = resetPasswordSchema.safeParse({ token: jeton, password: motDePasse });
    if (!saisie.success) {
      const champs: Record<string, string> = {};
      for (const probleme of saisie.error.issues) {
        const champ = probleme.path.map(String).join('.');
        if (champ === 'password')
          champs['password'] = t('erreurLongueur', { minimum: PASSWORD_MIN_LENGTH });
      }
      // Un jeton absent ou tronqué n'est pas une erreur de saisie : c'est un
      // lien abîmé, qui se corrige en refaisant la demande.
      if (!champs['password']) setErreur(t('erreurLienInvalide'));
      else setErreursChamps(champs);
      return;
    }

    setEnCours(true);
    try {
      await apiFetch<void>('/auth/password/reset', { method: 'POST', body: saisie.data });
      router.replace('/connexion?reinitialise=1');
      router.refresh();
    } catch (cause) {
      setErreur(messageDErreur(cause, { t, tErreurs }));
      setEnCours(false);
    }
  }

  if (!jeton) {
    return (
      <div className="space-y-4">
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {t('erreurLienInvalide')}
        </p>
        <Link
          href="/mot-de-passe-oublie"
          className="text-primary text-sm underline underline-offset-4 hover:no-underline"
        >
          {t('refaireLaDemande')}
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={soumettre} noValidate className="space-y-4">
      {erreur ? (
        <div
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 space-y-2 rounded-md border px-3 py-2 text-sm"
        >
          <p>{erreur}</p>
          <Link href="/mot-de-passe-oublie" className="underline underline-offset-4">
            {t('refaireLaDemande')}
          </Link>
        </div>
      ) : null}

      <FormField
        id="password"
        label={t('nouveau')}
        hint={t('aideLongueur', { minimum: PASSWORD_MIN_LENGTH })}
        required
        error={erreursChamps['password']}
      >
        <Input
          name="password"
          type="password"
          autoComplete="new-password"
          value={motDePasse}
          onChange={(evenement) => setMotDePasse(evenement.target.value)}
          disabled={enCours}
        />
      </FormField>

      <FormField
        id="confirmation"
        label={t('confirmation')}
        required
        error={erreursChamps['confirmation']}
      >
        <Input
          name="confirmation"
          type="password"
          autoComplete="new-password"
          value={confirmation}
          onChange={(evenement) => setConfirmation(evenement.target.value)}
          disabled={enCours}
        />
      </FormField>

      <Button type="submit" className="w-full" disabled={enCours}>
        <KeyRound aria-hidden="true" />
        {enCours ? t('enregistrementEnCours') : t('enregistrer')}
      </Button>
    </form>
  );
}

type Traduire = (cle: string) => string;

function messageDErreur(
  cause: unknown,
  { t, tErreurs }: { t: Traduire; tErreurs: Traduire },
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');
  // 409 : lien inconnu, expiré ou déjà servi — l'API ne dit pas lequel, et cet
  // écran n'a pas à le deviner (CA-2, CA-3).
  if (cause.code === 'CONFLICT') return t('erreurLienPerime');
  if (cause.code === 'VALIDATION_FAILED') return t('erreurMotDePasseRefuse');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
