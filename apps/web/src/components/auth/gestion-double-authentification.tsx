'use client';

import {
  totpCodeSchema,
  type MfaActivationResponse,
  type MfaSetupResponse,
  type MfaStatusResponse,
} from '@hrp/shared';
import { KeyRound, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';

/**
 * Réglage de la double authentification, écran `PLT-SEC-001` (HRP-015).
 *
 * Un seul écran couvre les trois moments : l'état, la configuration et la
 * désactivation. Les séparer obligerait à transporter un secret d'un écran à
 * l'autre — par l'URL, faute de mieux.
 *
 * Deux règles tiennent tout l'écran :
 *  • le secret et les codes de secours **ne sont jamais rechargés** : ils
 *    n'existent que dans la réponse qui les a produits, et disparaissent avec
 *    la page ;
 *  • rien n'est décidé ici. C'est l'API qui dit si la MFA est obligatoire ;
 *    cacher le bouton de désactivation est un confort, pas la protection.
 */
type Vue = 'etat' | 'configuration' | 'codes';

export function GestionDoubleAuthentification(): React.JSX.Element {
  const t = useTranslations('doubleAuthentification');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();

  const [statut, setStatut] = React.useState<MfaStatusResponse | null>(null);
  const [vue, setVue] = React.useState<Vue>('etat');
  const [amorce, setAmorce] = React.useState<MfaSetupResponse | null>(null);
  const [codes, setCodes] = React.useState<readonly string[]>([]);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const recharger = React.useCallback(async () => {
    try {
      setStatut(await apiFetch<MfaStatusResponse>('/auth/mfa'));
    } catch (cause) {
      setErreur(messageDErreur(cause, { t, tErreurs }));
    }
  }, [t, tErreurs]);

  // La lecture initiale n'appelle pas `recharger` : poser l'état depuis le
  // corps de l'effet déclencherait une cascade de rendus. Ici, l'écriture a
  // lieu dans la continuation de la promesse, et le drapeau `actif` empêche
  // d'écrire dans un composant déjà démonté.
  React.useEffect(() => {
    let actif = true;

    apiFetch<MfaStatusResponse>('/auth/mfa')
      .then((etat) => {
        if (actif) setStatut(etat);
      })
      .catch((cause: unknown) => {
        if (actif) setErreur(messageDErreur(cause, { t, tErreurs }));
      });

    return () => {
      actif = false;
    };
  }, [t, tErreurs]);

  async function demarrer(): Promise<void> {
    setErreur(null);
    setEnCours(true);
    try {
      setAmorce(await apiFetch<MfaSetupResponse>('/auth/mfa/configuration', { method: 'POST' }));
      setVue('configuration');
    } catch (cause) {
      setErreur(messageDErreur(cause, { t, tErreurs }));
    } finally {
      setEnCours(false);
    }
  }

  async function activer(code: string): Promise<void> {
    setErreur(null);
    setEnCours(true);
    try {
      const { codesDeSecours } = await apiFetch<MfaActivationResponse>('/auth/mfa/activation', {
        method: 'POST',
        body: { code },
      });

      setCodes(codesDeSecours);
      // Le secret ne sert plus : il quitte la mémoire du navigateur dès que
      // l'application d'authentification l'a enregistré.
      setAmorce(null);
      setVue('codes');
      await recharger();
    } catch (cause) {
      setErreur(messageDErreur(cause, { t, tErreurs }));
    } finally {
      setEnCours(false);
    }
  }

  async function desactiver(password: string): Promise<void> {
    setErreur(null);
    setEnCours(true);
    try {
      await apiFetch<void>('/auth/mfa/desactivation', { method: 'POST', body: { password } });
      await recharger();
    } catch (cause) {
      // Ici, un 401 désigne le mot de passe, pas un code : le message doit le
      // dire, sinon l'utilisateur cherche l'erreur au mauvais endroit.
      setErreur(messageDErreur(cause, { t, tErreurs }, 'erreurMotDePasse'));
    } finally {
      setEnCours(false);
    }
  }

  function terminer(): void {
    setCodes([]);
    setVue('etat');
    // La contrainte de configuration est levée côté serveur : le gabarit
    // authentifié doit relire l'acteur courant pour en tenir compte (CA-5).
    router.refresh();
  }

  if (!statut) {
    // L'erreur est affichée même sans état lisible : sans cela, une API
    // injoignable laisserait un « chargement » perpétuel sans explication.
    return erreur ? (
      <p
        role="alert"
        className="bg-destructive-surface text-destructive-on-surface border-destructive/40 max-w-xl rounded-md border px-3 py-2 text-sm"
      >
        {erreur}
      </p>
    ) : (
      <p role="status" className="text-muted-foreground text-sm">
        {t('chargement')}
      </p>
    );
  }

  return (
    <div className="max-w-xl space-y-6">
      {erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreur}
        </p>
      ) : null}

      {statut.obligatoire && !statut.active ? (
        <div className="border-border bg-muted/40 flex gap-3 rounded-md border px-4 py-3 text-sm">
          <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <div className="space-y-1">
            <p className="font-medium">{t('contrainteTitre')}</p>
            <p className="text-muted-foreground">{t('contrainteDescription')}</p>
          </div>
        </div>
      ) : null}

      {vue === 'codes' ? (
        <CodesDeSecours codes={codes} onTermine={terminer} />
      ) : vue === 'configuration' && amorce ? (
        <Configuration amorce={amorce} enCours={enCours} onActiver={activer} />
      ) : (
        <Etat statut={statut} enCours={enCours} onConfigurer={demarrer} onDesactiver={desactiver} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Etat({
  statut,
  enCours,
  onConfigurer,
  onDesactiver,
}: {
  statut: MfaStatusResponse;
  enCours: boolean;
  onConfigurer: () => void;
  onDesactiver: (password: string) => void;
}): React.JSX.Element {
  const t = useTranslations('doubleAuthentification');
  const [motDePasse, setMotDePasse] = React.useState('');

  if (!statut.active) {
    return (
      <div className="space-y-4">
        <p className="flex items-center gap-2 text-sm">
          <ShieldOff aria-hidden="true" className="text-muted-foreground size-4" />
          {t('etatInactive')}
        </p>
        <Button type="button" onClick={onConfigurer} disabled={enCours}>
          <KeyRound aria-hidden="true" />
          {enCours ? t('configurationEnCours') : t('configurer')}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="flex items-center gap-2 text-sm font-medium">
          <ShieldCheck aria-hidden="true" className="size-4" />
          {t('etatActive')}
        </p>
        <p className="text-muted-foreground text-sm">
          {t('codesRestants', { nombre: statut.codesDeSecoursRestants })}
        </p>
        {statut.codesDeSecoursRestants === 0 ? (
          <p className="text-muted-foreground text-sm">{t('codesEpuises')}</p>
        ) : null}
      </div>

      {statut.obligatoire ? (
        <p className="text-muted-foreground text-sm">{t('etatObligatoire')}</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(evenement) => {
            evenement.preventDefault();
            onDesactiver(motDePasse);
            setMotDePasse('');
          }}
        >
          <h2 className="text-sm font-medium">{t('desactiverTitre')}</h2>
          <p className="text-muted-foreground text-sm">{t('desactiverDescription')}</p>

          <FormField id="mot-de-passe-actuel" label={t('motDePasse')} required>
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              value={motDePasse}
              onChange={(evenement) => setMotDePasse(evenement.target.value)}
              disabled={enCours}
            />
          </FormField>

          <Button type="submit" variant="destructive" disabled={enCours || motDePasse.length === 0}>
            {enCours ? t('desactivationEnCours') : t('desactiver')}
          </Button>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Configuration({
  amorce,
  enCours,
  onActiver,
}: {
  amorce: MfaSetupResponse;
  enCours: boolean;
  onActiver: (code: string) => void;
}): React.JSX.Element {
  const t = useTranslations('doubleAuthentification');
  const [code, setCode] = React.useState('');
  const [erreurChamp, setErreurChamp] = React.useState<string | undefined>(undefined);

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="text-sm font-medium">{t('etape1')}</h2>
        <p className="text-muted-foreground text-sm">{t('etape1Description')}</p>

        <dl className="border-border rounded-md border px-4 py-3">
          <dt className="text-muted-foreground text-xs">{t('cleManuelle')}</dt>
          {/* Découpée en groupes de quatre : la clé est recopiée à la main. */}
          <dd className="font-mono text-sm break-all select-all">{enGroupes(amorce.secret)}</dd>
        </dl>

        {/* Un lien `otpauth://` : l'application d'authentification du poste ou
            du téléphone s'en saisit sans passer par une photo de code. */}
        <a className="text-primary text-sm underline underline-offset-4" href={amorce.otpauth}>
          {t('ouvrirDansApplication')}
        </a>
      </section>

      <form
        className="space-y-3"
        noValidate
        onSubmit={(evenement) => {
          evenement.preventDefault();
          const saisie = totpCodeSchema.safeParse(code);
          if (!saisie.success) {
            setErreurChamp(t('erreurFormat'));
            return;
          }
          setErreurChamp(undefined);
          onActiver(saisie.data);
        }}
      >
        <h2 className="text-sm font-medium">{t('etape2')}</h2>

        <FormField id="code-activation" label={t('code')} required error={erreurChamp}>
          <Input
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            spellCheck={false}
            value={code}
            onChange={(evenement) => setCode(evenement.target.value)}
            disabled={enCours}
          />
        </FormField>

        <Button type="submit" disabled={enCours}>
          <ShieldCheck aria-hidden="true" />
          {enCours ? t('activationEnCours') : t('activer')}
        </Button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------

function CodesDeSecours({
  codes,
  onTermine,
}: {
  codes: readonly string[];
  onTermine: () => void;
}): React.JSX.Element {
  const t = useTranslations('doubleAuthentification');

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t('codesTitre')}</h2>
        <p className="text-muted-foreground text-sm">{t('codesDescription')}</p>
      </div>

      <ul className="border-border grid grid-cols-2 gap-2 rounded-md border px-4 py-3 font-mono text-sm">
        {codes.map((code) => (
          <li key={code} className="select-all">
            {code}
          </li>
        ))}
      </ul>

      <Button type="button" onClick={onTermine}>
        {t('codesConfirmation')}
      </Button>
    </section>
  );
}

// ---------------------------------------------------------------------------

/** Découpe la clé en groupes de quatre caractères, pour la recopie. */
function enGroupes(secret: string): string {
  return (secret.match(/.{1,4}/g) ?? [secret]).join(' ');
}

type Traduire = (cle: string) => string;

function messageDErreur(
  cause: unknown,
  { t, tErreurs }: { t: Traduire; tErreurs: Traduire },
  refus: 'erreurCode' | 'erreurMotDePasse' = 'erreurCode',
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');
  // 401 ici n'est pas « votre session a expiré » : c'est le code ou le mot de
  // passe que l'API vient de refuser.
  if (cause.code === 'UNAUTHENTICATED') return t(refus);
  if (cause.code === 'FORBIDDEN') return t('erreurInterdite');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
