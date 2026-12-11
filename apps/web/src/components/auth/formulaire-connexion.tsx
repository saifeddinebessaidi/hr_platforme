'use client';

import { LOGIN_STATUS, SSO_DEMARRER_CHEMIN, loginSchema, type LoginResponse } from '@hrp/shared';
import { KeyRound, LogIn } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { FormulaireCodeMfa } from '@/components/auth/formulaire-code-mfa';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { API_BASE_URL, API_PREFIX, ApiError, RESEAU, apiFetch } from '@/lib/api';

/**
 * Formulaire de connexion, écran `PLT-LOG-001` (HRP-013).
 *
 * Deux règles le gouvernent :
 *  • **message neutre** — adresse inconnue, mot de passe faux, compte
 *    désactivé et entreprise inexistante donnent la même phrase, parce que
 *    l'API donne la même réponse (CA-2, CA-3) ;
 *  • **aucune destination décidée ici** — le serveur renvoie le chemin, le
 *    navigateur s'y rend. La matrice des rôles ne descend pas dans le client.
 */
export function FormulaireConnexion(): React.JSX.Element {
  const t = useTranslations('connexion');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();

  const [entreprise, setEntreprise] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [motDePasse, setMotDePasse] = React.useState('');
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [erreursChamps, setErreursChamps] = React.useState<Record<string, string>>({});
  const [enCours, setEnCours] = React.useState(false);

  /**
   * Étape courante. Le mot de passe reconnu ne vaut pas connexion : lorsque
   * l'API répond « second facteur attendu », aucune session n'existe encore et
   * c'est l'épreuve qui prend la main (HRP-015, CA-3).
   */
  const [etape, setEtape] = React.useState<'identifiants' | 'code'>('identifiants');

  async function soumettre(evenement: React.FormEvent<HTMLFormElement>): Promise<void> {
    evenement.preventDefault();
    setErreur(null);
    setErreursChamps({});

    // Le même schéma que celui qui valide côté API : la saisie manifestement
    // incomplète ne part pas sur le réseau, mais rien ne repose sur ce
    // contrôle — le serveur revalide (ADR 0002).
    const saisie = loginSchema.safeParse({
      ...(entreprise.trim() ? { entreprise: entreprise.trim() } : {}),
      email: email.trim(),
      password: motDePasse,
    });

    if (!saisie.success) {
      const champs: Record<string, string> = {};
      for (const probleme of saisie.error.issues) {
        const champ = probleme.path.map(String).join('.');
        champs[champ] ??= champ === 'email' ? t('erreurAdresse') : t('erreurChampObligatoire');
      }
      setErreursChamps(champs);
      return;
    }

    setEnCours(true);
    try {
      const resultat = await apiFetch<LoginResponse>('/auth/login', {
        method: 'POST',
        body: saisie.data,
      });

      if (resultat.statut === LOGIN_STATUS.MFA_REQUISE) {
        // Rien n'est conservé de la saisie : l'épreuve vit dans un cookie
        // `httpOnly` posé par l'API, le navigateur n'a ni mot de passe ni
        // jeton à garder en mémoire.
        setMotDePasse('');
        setEtape('code');
        setEnCours(false);
        return;
      }

      // `replace` et non `push` : l'écran de connexion ne doit pas rester dans
      // l'historique, pour que le retour arrière n'y ramène pas après coup.
      router.replace(resultat.destination as never);
      router.refresh();
    } catch (cause) {
      setErreur(messageDErreur(cause, { t, tErreurs }));
      setEnCours(false);
    }
  }

  if (etape === 'code') {
    return (
      <FormulaireCodeMfa
        onRecommencer={() => {
          setErreur(null);
          setEtape('identifiants');
        }}
      />
    );
  }

  // `method="post"` : si le JavaScript ne s'exécute pas, l'envoi natif ne met
  // jamais le mot de passe dans l'URL (historique, journaux d'accès).
  return (
    <form method="post" onSubmit={soumettre} noValidate className="space-y-4">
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
        label={t('entreprise')}
        hint={t('entrepriseAide')}
        error={erreursChamps['entreprise']}
      >
        <Input
          name="entreprise"
          autoComplete="organization"
          value={entreprise}
          onChange={(evenement) => setEntreprise(evenement.target.value)}
          disabled={enCours}
        />
      </FormField>

      <FormField id="email" label={t('adresse')} required error={erreursChamps['email']}>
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

      <FormField id="password" label={t('motDePasse')} required error={erreursChamps['password']}>
        <Input
          name="password"
          type="password"
          autoComplete="current-password"
          value={motDePasse}
          onChange={(evenement) => setMotDePasse(evenement.target.value)}
          disabled={enCours}
        />
      </FormField>

      <Button type="submit" className="w-full" disabled={enCours}>
        <LogIn aria-hidden="true" />
        {enCours ? t('connexionEnCours') : t('seConnecter')}
      </Button>

      {/*
        `HRP-133` — un **lien** et non un bouton : c'est une navigation vers le
        fournisseur de l'entreprise, qui revient sur la plateforme. Il emporte
        l'entreprise saisie ; sans elle, c'est le sous-domaine qui la désigne.
      */}
      <a
        href={urlSso(entreprise)}
        className="border-input hover:bg-accent flex h-9 w-full items-center justify-center gap-2 rounded-md border text-sm"
      >
        <KeyRound aria-hidden="true" className="size-4" />
        {t('sso.bouton')}
      </a>
    </form>
  );
}

type Traduire = (cle: string) => string;

/**
 * Phrase française d'une anomalie de connexion.
 *
 * Le 401 reçoit une phrase **propre à cet écran** : le message générique
 * (« votre session a expiré ») serait faux ici, et surtout il ne doit rien
 * dire de plus que « ces identifiants ne conviennent pas » (CA-2, CA-3).
 */
function messageDErreur(
  cause: unknown,
  { t, tErreurs }: { t: Traduire; tErreurs: Traduire },
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');
  if (cause.code === 'UNAUTHENTICATED') return t('erreurIdentifiants');
  // `HRP-133`, `CA-4` — le mot de passe est reconnu, mais l'entreprise
  // impose son fournisseur : on nomme la porte à prendre.
  if (cause.details?.some((d) => d.rule === 'sso-requis')) return t('sso.motDePasseFerme');
  if (cause.code === 'RATE_LIMITED') return t('erreurTropDeTentatives');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}

function urlSso(entreprise: string): string {
  // Pas de `new URL` : relayée (`API_RELAIS`), la base est vide et le chemin
  // relatif à la page — `new URL` sans base lèverait, au rendu serveur compris.
  const chemin = `${API_BASE_URL}/${API_PREFIX}${SSO_DEMARRER_CHEMIN}`;
  const nom = entreprise.trim();
  return nom ? `${chemin}?${new URLSearchParams({ entreprise: nom }).toString()}` : chemin;
}
