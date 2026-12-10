'use client';

import {
  PASSWORD_MIN_LENGTH,
  accepterInvitationSchema,
  type AcceptationResponse,
} from '@hrp/shared';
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
 * Acceptation d'une invitation (HRP-023, CA-2 et CA-3).
 *
 * L'invité ne saisit **que** son mot de passe : son adresse et ses rôles sont
 * déjà portés par le jeton du lien. Les lui redemander ouvrirait la porte à
 * les changer.
 *
 * L'API renvoie le même 409 pour un lien inconnu, expiré ou déjà servi ; cet
 * écran le traduit en une invitation à en demander un nouveau — lui-même ne
 * peut pas le renvoyer, seul son inviteur le peut.
 */
export function FormulaireInvitation(): React.JSX.Element {
  const t = useTranslations('invitation');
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

    const saisie = accepterInvitationSchema.safeParse({ jeton, motDePasse });
    if (!saisie.success) {
      const trop_court = saisie.error.issues.some((probleme) =>
        probleme.path.includes('motDePasse'),
      );

      // Un jeton absent ou tronqué n'est pas une erreur de saisie : c'est un
      // lien abîmé, que l'invité ne corrigera pas en retapant quoi que ce soit.
      if (trop_court) {
        setErreursChamps({ motDePasse: t('erreurLongueur', { minimum: PASSWORD_MIN_LENGTH }) });
      } else {
        setErreur(t('erreurLienInvalide'));
      }
      return;
    }

    setEnCours(true);
    try {
      const reponse = await apiFetch<AcceptationResponse>('/auth/invitation/accepter', {
        method: 'POST',
        body: saisie.data,
      });

      // La destination vient du serveur, jamais du navigateur (`HRP-013`) :
      // c'est lui qui connaît les rôles tout juste attribués.
      router.replace(reponse.destination as never);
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
          href="/connexion"
          className="text-primary text-sm underline underline-offset-4 hover:no-underline"
        >
          {t('allerConnexion')}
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
          <Link href="/connexion" className="underline underline-offset-4">
            {t('allerConnexion')}
          </Link>
        </div>
      ) : null}

      <FormField
        id="motDePasse"
        label={t('motDePasse')}
        hint={t('aideLongueur', { minimum: PASSWORD_MIN_LENGTH })}
        required
        error={erreursChamps['motDePasse']}
      >
        <Input
          name="motDePasse"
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
        {enCours ? t('activationEnCours') : t('activer')}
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
  // écran n'a pas à le deviner (CA-3).
  if (cause.code === 'CONFLICT') return t('erreurLienPerime');
  if (cause.code === 'VALIDATION_FAILED') return t('erreurMotDePasseRefuse');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
