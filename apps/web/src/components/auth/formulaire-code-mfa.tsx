'use client';

import { mfaCodeSchema, type SessionResponse } from '@hrp/shared';
import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';

export interface FormulaireCodeMfaProps {
  /** Ramène à la saisie des identifiants : l'épreuve est perdue, il faut la rouvrir. */
  onRecommencer: () => void;
}

/**
 * Second facteur à la connexion, écran `PLT-LOG-001` (HRP-015, CA-3).
 *
 * Ce formulaire ne connaît **ni l'utilisateur ni l'entreprise** : l'épreuve
 * vit dans un cookie `httpOnly` posé par l'API, hors de portée de ce script.
 * Il n'a donc rien à transmettre d'autre que le code — et rien à ranger.
 *
 * Le même champ accepte un code TOTP et un code de secours : les distinguer à
 * l'écran apprendrait à un attaquant ce que le compte possède.
 */
export function FormulaireCodeMfa({ onRecommencer }: FormulaireCodeMfaProps): React.JSX.Element {
  const t = useTranslations('doubleAuthentification');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();

  const [code, setCode] = React.useState('');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [erreurChamp, setErreurChamp] = React.useState<string | undefined>(undefined);
  const [enCours, setEnCours] = React.useState(false);

  // Le champ prend le focus à l'affichage : l'utilisateur vient de valider son
  // mot de passe, il a déjà son téléphone en main.
  const champ = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => champ.current?.focus(), []);

  async function soumettre(evenement: React.FormEvent<HTMLFormElement>): Promise<void> {
    evenement.preventDefault();
    setErreur(null);
    setErreurChamp(undefined);

    const saisie = mfaCodeSchema.safeParse(code);
    if (!saisie.success) {
      setErreurChamp(t('erreurFormat'));
      return;
    }

    setEnCours(true);
    try {
      const { destination } = await apiFetch<SessionResponse>('/auth/mfa/challenge', {
        method: 'POST',
        body: { code: saisie.data },
      });

      router.replace(destination as never);
      router.refresh();
    } catch (cause) {
      setErreur(messageDErreur(cause, { t, tErreurs }));
      setCode('');
      setEnCours(false);
      champ.current?.focus();
    }
  }

  return (
    <form onSubmit={soumettre} noValidate className="space-y-4">
      {/* Le cadre de l'écran annonce « Connexion » : cette étape dit, elle,
          ce qui est attendu maintenant. */}
      <div className="space-y-1 text-center">
        <h2 className="text-base font-medium">{t('codeTitre')}</h2>
        <p className="text-muted-foreground text-sm">{t('codeDescription')}</p>
      </div>

      {erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreur}
        </p>
      ) : null}

      <FormField id="code" label={t('code')} hint={t('codeAide')} required error={erreurChamp}>
        <Input
          ref={champ}
          name="code"
          // `one-time-code` déclenche la proposition du code reçu par
          // l'appareil, et `inputMode` ouvre le pavé numérique sur mobile.
          autoComplete="one-time-code"
          inputMode="text"
          autoCapitalize="characters"
          spellCheck={false}
          value={code}
          onChange={(evenement) => setCode(evenement.target.value)}
          disabled={enCours}
        />
      </FormField>

      <Button type="submit" className="w-full" disabled={enCours}>
        <ShieldCheck aria-hidden="true" />
        {enCours ? t('verificationEnCours') : t('verifier')}
      </Button>

      <Button type="button" variant="ghost" className="w-full" onClick={onRecommencer}>
        {t('recommencer')}
      </Button>
    </form>
  );
}

type Traduire = (cle: string) => string;

/**
 * Phrase française d'un refus de second facteur.
 *
 * L'API répond 401 aussi bien pour un code faux que pour une épreuve expirée
 * ou épuisée — c'est voulu. Le message, lui, doit rester utile : il invite à
 * vérifier l'heure du téléphone, cause la plus fréquente d'un code refusé, et
 * laisse la porte ouverte à un recommencement.
 */
function messageDErreur(
  cause: unknown,
  { t, tErreurs }: { t: Traduire; tErreurs: Traduire },
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');
  if (cause.code === 'UNAUTHENTICATED') return t('erreurCode');
  if (cause.code === 'RATE_LIMITED') return tErreurs('RATE_LIMITED');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
