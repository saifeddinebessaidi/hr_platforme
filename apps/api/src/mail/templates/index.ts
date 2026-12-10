import { echapper, htmlLayout, texteLayout } from './layout';

/**
 * Catalogue des gabarits de courriel (HRP-029).
 *
 * Chaque gabarit déclare **le type de ses variables**. C'est la mesure qui
 * tient `CA-3` : le gabarit de notification d'évaluation n'accepte ni note, ni
 * commentaire, ni montant — le compilateur refuse de les lui passer. Une règle
 * de relecture aurait fini par céder ; un type, non.
 *
 * Règle commune : **aucune donnée RH sensible dans le corps**, seulement un
 * lien vers la plateforme. Un courriel traverse des serveurs que nous ne
 * maîtrisons pas et reste des années dans une boîte de réception.
 */

export interface EmailTemplate<TVars> {
  key: string;
  subject: (vars: TVars) => string;
  text: (vars: TVars) => string;
  html: (vars: TVars) => string;
}

function template<TVars>(definition: EmailTemplate<TVars>): EmailTemplate<TVars> {
  return definition;
}

// ---------------------------------------------------------------------------

export interface InvitationVars {
  prenom: string;
  entreprise: string;
  lien: string;
}

/** Invitation d'un utilisateur (`HRP-023`). */
const invitation = template<InvitationVars>({
  key: 'invitation',
  subject: ({ entreprise }) => `Votre accès à la plateforme RH de ${entreprise}`,
  text: ({ prenom, entreprise, lien }) =>
    texteLayout({
      titre: 'Votre accès à la plateforme RH',
      paragraphes: [
        `Bonjour ${prenom},`,
        `${entreprise} vous a ouvert un accès à sa plateforme RH.`,
        'Le lien ci-dessous vous permet de choisir votre mot de passe. Il expire dans 7 jours.',
      ],
      action: { libelle: 'Activer mon accès', lien },
    }),
  html: ({ prenom, entreprise, lien }) =>
    htmlLayout({
      titre: 'Votre accès à la plateforme RH',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        `${echapper(entreprise)} vous a ouvert un accès à sa plateforme RH.`,
        'Le lien ci-dessous vous permet de choisir votre mot de passe. Il expire dans 7 jours.',
      ],
      action: { libelle: 'Activer mon accès', lien },
    }),
});

// ---------------------------------------------------------------------------

export interface ReinitialisationVars {
  prenom: string;
  lien: string;
  /** Validité du lien, en minutes. */
  minutes: number;
}

/** Lien de réinitialisation de mot de passe (`HRP-014`). */
const reinitialisationMotDePasse = template<ReinitialisationVars>({
  key: 'reinitialisation-mot-de-passe',
  subject: () => 'Réinitialisation de votre mot de passe',
  text: ({ prenom, lien, minutes }) =>
    texteLayout({
      titre: 'Réinitialisation de votre mot de passe',
      paragraphes: [
        `Bonjour ${prenom},`,
        `Vous avez demandé à réinitialiser votre mot de passe. Le lien ci-dessous est valable ${minutes} minutes et ne peut servir qu'une fois.`,
        "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe reste inchangé.",
      ],
      action: { libelle: 'Choisir un nouveau mot de passe', lien },
    }),
  html: ({ prenom, lien, minutes }) =>
    htmlLayout({
      titre: 'Réinitialisation de votre mot de passe',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        `Vous avez demandé à réinitialiser votre mot de passe. Le lien ci-dessous est valable ${minutes} minutes et ne peut servir qu'une fois.`,
        "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe reste inchangé.",
      ],
      action: { libelle: 'Choisir un nouveau mot de passe', lien },
    }),
});

// ---------------------------------------------------------------------------

export interface MotDePasseModifieVars {
  prenom: string;
  lien: string;
}

/**
 * Confirmation d'un changement de mot de passe (`HRP-014`, CA-4).
 *
 * Son intérêt n'est pas la politesse : c'est le seul signal qu'a un utilisateur
 * dont le compte vient d'être repris par quelqu'un d'autre.
 */
const motDePasseModifie = template<MotDePasseModifieVars>({
  key: 'mot-de-passe-modifie',
  subject: () => 'Votre mot de passe a été modifié',
  text: ({ prenom, lien }) =>
    texteLayout({
      titre: 'Votre mot de passe a été modifié',
      paragraphes: [
        `Bonjour ${prenom},`,
        "Votre mot de passe vient d'être modifié, et toutes vos sessions ouvertes ont été fermées.",
        "Si vous n'êtes pas à l'origine de ce changement, contactez sans attendre votre service RH.",
      ],
      action: { libelle: 'Me connecter', lien },
    }),
  html: ({ prenom, lien }) =>
    htmlLayout({
      titre: 'Votre mot de passe a été modifié',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        "Votre mot de passe vient d'être modifié, et toutes vos sessions ouvertes ont été fermées.",
        "Si vous n'êtes pas à l'origine de ce changement, contactez sans attendre votre service RH.",
      ],
      action: { libelle: 'Me connecter', lien },
    }),
});

// ---------------------------------------------------------------------------

export interface CompteVerrouilleVars {
  prenom: string;
  /** Durée du verrou, en minutes. */
  minutes: number;
  lien: string;
}

/**
 * Alerte de verrouillage après échecs répétés (`HRP-015`, CA-1).
 *
 * Ce message est souvent le seul signal qu'a le titulaire qu'on essaie
 * d'entrer chez lui. Il ne dit **pas** si une tentative a réussi, ni d'où
 * elles venaient : une adresse IP dans un courriel n'apprend rien à son
 * destinataire et renseignerait un attaquant qui lirait la boîte.
 */
const compteVerrouille = template<CompteVerrouilleVars>({
  key: 'compte-verrouille',
  subject: () => 'Tentatives de connexion répétées sur votre compte',
  text: ({ prenom, minutes, lien }) =>
    texteLayout({
      titre: 'Votre compte a été temporairement verrouillé',
      paragraphes: [
        `Bonjour ${prenom},`,
        `Plusieurs tentatives de connexion ont échoué sur votre compte. Par précaution, il est verrouillé pendant ${minutes} minutes, puis redeviendra accessible sans aucune démarche.`,
        'Si ces tentatives sont les vôtres, patientez puis réessayez. Sinon, changez votre mot de passe dès la fin du verrou et prévenez votre service RH.',
      ],
      action: { libelle: 'Réinitialiser mon mot de passe', lien },
    }),
  html: ({ prenom, minutes, lien }) =>
    htmlLayout({
      titre: 'Votre compte a été temporairement verrouillé',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        `Plusieurs tentatives de connexion ont échoué sur votre compte. Par précaution, il est verrouillé pendant ${minutes} minutes, puis redeviendra accessible sans aucune démarche.`,
        'Si ces tentatives sont les vôtres, patientez puis réessayez. Sinon, changez votre mot de passe dès la fin du verrou et prévenez votre service RH.',
      ],
      action: { libelle: 'Réinitialiser mon mot de passe', lien },
    }),
});

// ---------------------------------------------------------------------------

export interface DoubleAuthentificationVars {
  prenom: string;
  lien: string;
}

/**
 * Confirmation d'activation ou de désactivation du second facteur
 * (`HRP-015`, CA-3).
 *
 * Même rôle que `mot-de-passe-modifie` : prévenir le titulaire d'un
 * changement qu'il n'a peut-être pas demandé. Retirer la MFA d'un compte
 * repris est exactement ce que cherche un attaquant.
 */
const doubleAuthentificationModifiee = template<DoubleAuthentificationVars>({
  key: 'double-authentification-modifiee',
  subject: () => 'Votre double authentification a été modifiée',
  text: ({ prenom, lien }) =>
    texteLayout({
      titre: 'Votre double authentification a été modifiée',
      paragraphes: [
        `Bonjour ${prenom},`,
        "Le réglage de la double authentification de votre compte vient d'être modifié.",
        "Si vous n'êtes pas à l'origine de ce changement, contactez sans attendre votre service RH.",
      ],
      action: { libelle: 'Voir mes réglages de sécurité', lien },
    }),
  html: ({ prenom, lien }) =>
    htmlLayout({
      titre: 'Votre double authentification a été modifiée',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        "Le réglage de la double authentification de votre compte vient d'être modifié.",
        "Si vous n'êtes pas à l'origine de ce changement, contactez sans attendre votre service RH.",
      ],
      action: { libelle: 'Voir mes réglages de sécurité', lien },
    }),
});

// ---------------------------------------------------------------------------

/**
 * Variables de la notification d'évaluation (CA-3).
 *
 * Elles sont **exhaustives**. Il n'existe ni `note`, ni `score`, ni
 * `commentaire`, ni `salaire` : le gabarit ne peut pas en afficher, parce
 * qu'on ne peut pas les lui donner. Le courriel annonce qu'une évaluation est
 * disponible et renvoie vers la plateforme ; le contenu se lit connecté.
 */
export interface NotificationEvaluationVars {
  prenom: string;
  /** Libellé de la campagne, par exemple « Revue annuelle 2026 ». */
  campagne: string;
  lien: string;
}

const notificationEvaluation = template<NotificationEvaluationVars>({
  key: 'notification-evaluation',
  subject: ({ campagne }) => `Votre évaluation « ${campagne} » est disponible`,
  text: ({ prenom, campagne, lien }) =>
    texteLayout({
      titre: 'Votre évaluation est disponible',
      paragraphes: [
        `Bonjour ${prenom},`,
        `Votre évaluation de la campagne « ${campagne} » est consultable sur la plateforme.`,
        'Son contenu ne figure pas dans ce message : connectez-vous pour le lire.',
      ],
      action: { libelle: 'Consulter mon évaluation', lien },
    }),
  html: ({ prenom, campagne, lien }) =>
    htmlLayout({
      titre: 'Votre évaluation est disponible',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        `Votre évaluation de la campagne « ${echapper(campagne)} » est consultable sur la plateforme.`,
        'Son contenu ne figure pas dans ce message : connectez-vous pour le lire.',
      ],
      action: { libelle: 'Consulter mon évaluation', lien },
    }),
});

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

export interface NotificationPlateformeVars {
  prenom: string;
  /** Objet, pris dans le catalogue de notifications. Jamais une donnée RH. */
  sujet: string;
  /** Phrase du corps, même origine et même règle. */
  phrase: string;
  /** Libellé du bouton. */
  action: string;
  lien: string;
}

/**
 * Le courriel qui double une notification applicative (`HRP-066`).
 *
 * **Un seul gabarit pour tous les types**, et c'est la mesure qui tient la
 * règle de confidentialité : ses variables sont `sujet`, `phrase` et `action`,
 * trois textes **pris dans le catalogue de notifications** et fixés à la
 * compilation. Il n'existe donc aucun chemin par lequel un motif de refus ou
 * un type de congé pourrait s'y glisser — la consigne de `HRP-029` cesse
 * d'être une règle de relecture pour devenir une impossibilité de structure.
 *
 * Un gabarit par type aurait eu l'avantage d'un ton plus juste et
 * l'inconvénient de rouvrir, à chaque ajout, la question de ce qu'on y met.
 */
const notificationPlateforme = template<NotificationPlateformeVars>({
  key: 'notification-plateforme',
  subject: ({ sujet }) => sujet,
  text: ({ prenom, sujet, phrase, action, lien }) =>
    texteLayout({
      titre: sujet,
      paragraphes: [`Bonjour ${prenom},`, phrase],
      action: { libelle: action, lien },
    }),
  html: ({ prenom, sujet, phrase, action, lien }) =>
    htmlLayout({
      titre: echapper(sujet),
      paragraphes: [`Bonjour ${echapper(prenom)},`, echapper(phrase)],
      action: { libelle: action, lien },
    }),
});

export const TEMPLATES = {
  invitation,
  'reinitialisation-mot-de-passe': reinitialisationMotDePasse,
  'mot-de-passe-modifie': motDePasseModifie,
  'compte-verrouille': compteVerrouille,
  'double-authentification-modifiee': doubleAuthentificationModifiee,
  'notification-evaluation': notificationEvaluation,
  'notification-plateforme': notificationPlateforme,
} as const;

export type TemplateKey = keyof typeof TEMPLATES;

/** Variables attendues par un gabarit donné. */
export type TemplateVars<K extends TemplateKey> =
  (typeof TEMPLATES)[K] extends EmailTemplate<infer V> ? V : never;

export interface RenderedBody {
  subject: string;
  text: string;
  html: string;
}

/** Rend un gabarit. Le couple clé / variables est vérifié à la compilation. */
export function renderTemplate<K extends TemplateKey>(key: K, vars: TemplateVars<K>): RenderedBody {
  const gabarit = TEMPLATES[key] as EmailTemplate<TemplateVars<K>>;
  return {
    subject: gabarit.subject(vars),
    text: gabarit.text(vars),
    html: gabarit.html(vars),
  };
}
