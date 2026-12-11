import { createHash, randomBytes, timingSafeEqual, verify, X509Certificate } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { TOLERANCE_HORLOGE_SSO_MS } from '@hrp/shared';
import { EXC_C14N, canonicaliser } from './c14n';
import {
  XmlInvalide,
  analyserXml,
  attribut,
  descendants,
  enfant,
  enfants,
  texteDe,
  tousLesElements,
  type ElementXml,
} from './xml';

/**
 * SAML 2.0, profil Web Browser SSO (`HRP-133`) — liaison **Redirect** à
 * l'aller, **POST** au retour.
 *
 * Écrit à la main, comme le lecteur XML qu'il emploie, et donc volontairement
 * **étroit** : tout ce qui sort du profil retenu est refusé plutôt que
 * « géré au mieux », parce qu'un validateur de signature qui tolère est un
 * validateur qu'on contourne.
 *
 *  - une signature `rsa-sha256` (ou `sha512`), condensat `sha256` (ou
 *    `sha512`) — **SHA-1 refusé** ;
 *  - transformations `enveloped-signature` puis canonicalisation exclusive,
 *    rien d'autre ;
 *  - le certificat est **celui de la configuration**, jamais celui que la
 *    réponse transporte dans `KeyInfo` — sans quoi n'importe qui signerait
 *    avec sa propre clé ;
 *  - **anti-enveloppement** : exactement une assertion dans tout le
 *    document, un identifiant référencé unique, et les données lues **dans
 *    l'élément signé** et nulle part ailleurs ;
 *  - assertion chiffrée refusée, connexion initiée par le fournisseur
 *    refusée (`InResponseTo` exigé) — c'est la tentative à usage unique qui
 *    ferme le rejeu.
 */

export const NS = {
  protocole: 'urn:oasis:names:tc:SAML:2.0:protocol',
  assertion: 'urn:oasis:names:tc:SAML:2.0:assertion',
  dsig: 'http://www.w3.org/2000/09/xmldsig#',
} as const;

const SUCCES = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const CONFIRMATION_BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';
const ENVELOPPEE = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

const ALGORITHMES_SIGNATURE: Readonly<Record<string, string>> = {
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256': 'sha256',
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512': 'sha512',
};
const ALGORITHMES_CONDENSAT: Readonly<Record<string, string>> = {
  'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256',
  'http://www.w3.org/2001/04/xmlenc#sha512': 'sha512',
};

/** Noms usuels de l'attribut qui porte l'adresse, essayés dans cet ordre. */
const ATTRIBUTS_EMAIL_USUELS = [
  'email',
  'mail',
  'emailAddress',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'urn:oid:0.9.2342.19200300.100.1.3',
] as const;

// ---------------------------------------------------------------------------
// Aller : la requête d'authentification
// ---------------------------------------------------------------------------

export interface RequeteSaml {
  /** Identifiant de la requête, attendu au retour dans `InResponseTo`. */
  id: string;
  /** Adresse de redirection vers le fournisseur. */
  url: string;
}

export function requeteAuthentification(params: {
  pointConnexion: string;
  entityId: string;
  acsUrl: string;
  relayState: string;
  maintenant: Date;
}): RequeteSaml {
  // Un identifiant XML commence par une lettre (`xs:ID`).
  const id = `_${randomBytes(20).toString('hex')}`;
  const xml =
    `<samlp:AuthnRequest xmlns:samlp="${NS.protocole}" xmlns:saml="${NS.assertion}"` +
    ` ID="${id}" Version="2.0" IssueInstant="${params.maintenant.toISOString()}"` +
    ` Destination="${echapper(params.pointConnexion)}"` +
    ` AssertionConsumerServiceURL="${echapper(params.acsUrl)}"` +
    ` ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">` +
    `<saml:Issuer>${echapper(params.entityId)}</saml:Issuer>` +
    `<samlp:NameIDPolicy Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" AllowCreate="true"/>` +
    `</samlp:AuthnRequest>`;
  const url = new URL(params.pointConnexion);
  url.searchParams.set('SAMLRequest', deflateRawSync(Buffer.from(xml, 'utf8')).toString('base64'));
  url.searchParams.set('RelayState', params.relayState);
  return { id, url: url.toString() };
}

function echapper(valeur: string): string {
  return valeur
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;')
    .replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Retour : la réponse du fournisseur
// ---------------------------------------------------------------------------

export interface AttentesSaml {
  /** `Issuer` attendu : l'identifiant d'entité du fournisseur. */
  emetteur: string;
  /** Certificat PEM de la configuration — le seul qui fasse foi. */
  certificat: string;
  /** Audience attendue : l'identifiant d'entité de la plateforme. */
  entityId: string;
  acsUrl: string;
  requestId: string;
  attributEmail: string | null;
  maintenant: Date;
}

export interface IdentiteSaml {
  /** `NameID` — le sujet, épinglé au compte. */
  sujet: string;
  email: string | null;
}

/** Motif de rejet — au journal seulement, jamais à l'écran (`CA-8`). */
export type RejetSaml =
  | 'xml-invalide'
  | 'racine-inattendue'
  | 'statut-echec'
  | 'destination'
  | 'reponse-a'
  | 'assertion-absente'
  | 'assertions-multiples'
  | 'assertion-chiffree'
  | 'signature-absente'
  | 'signature-multiple'
  | 'reference'
  | 'identifiant-ambigu'
  | 'transformation'
  | 'algorithme'
  | 'condensat'
  | 'signature'
  | 'certificat'
  | 'emetteur'
  | 'dates'
  | 'audience'
  | 'confirmation'
  | 'sujet-absent';

export type ResultatSaml = { ok: true; identite: IdentiteSaml } | { ok: false; rejet: RejetSaml };

class Rejet extends Error {
  constructor(readonly rejet: RejetSaml) {
    super(rejet);
  }
}

export function validerReponseSaml(reponseBase64: string, attentes: AttentesSaml): ResultatSaml {
  try {
    return { ok: true, identite: valider(reponseBase64, attentes) };
  } catch (cause) {
    if (cause instanceof Rejet) return { ok: false, rejet: cause.rejet };
    if (cause instanceof XmlInvalide) return { ok: false, rejet: 'xml-invalide' };
    throw cause;
  }
}

function valider(reponseBase64: string, attentes: AttentesSaml): IdentiteSaml {
  const xml = Buffer.from(reponseBase64.replace(/\s+/g, ''), 'base64').toString('utf8');
  const racine = analyserXml(xml);

  if (racine.uri !== NS.protocole || racine.local !== 'Response')
    throw new Rejet('racine-inattendue');
  if (attribut(racine, 'Version') !== '2.0') throw new Rejet('racine-inattendue');

  const destination = attribut(racine, 'Destination');
  if (destination !== null && destination !== attentes.acsUrl) throw new Rejet('destination');
  if (attribut(racine, 'InResponseTo') !== attentes.requestId) throw new Rejet('reponse-a');

  const statut = enfant(racine, NS.protocole, 'Status');
  const code = statut ? enfant(statut, NS.protocole, 'StatusCode') : null;
  if (!code || attribut(code, 'Value') !== SUCCES) throw new Rejet('statut-echec');

  if (descendants(racine, NS.assertion, 'EncryptedAssertion').length > 0) {
    throw new Rejet('assertion-chiffree');
  }
  const assertions = descendants(racine, NS.assertion, 'Assertion');
  if (assertions.length === 0) throw new Rejet('assertion-absente');
  if (assertions.length > 1) throw new Rejet('assertions-multiples');
  const assertion = assertions[0] as ElementXml;
  // L'assertion est fille directe de la réponse : une assertion nichée
  // ailleurs (dans une extension, par exemple) est la forme typique d'un
  // enveloppement.
  if (assertion.parent !== racine) throw new Rejet('assertions-multiples');

  // La signature couvre la réponse entière ou l'assertion ; l'une suffit,
  // puisque l'assertion est contenue dans la réponse.
  const signee = elementSigne(racine, assertion);
  verifierSignature(signee, racine, attentes.certificat);

  return lireAssertion(assertion, attentes);
}

/** L'élément dont la signature couvre l'assertion — elle ou la réponse. */
function elementSigne(racine: ElementXml, assertion: ElementXml): ElementXml {
  const surAssertion = enfants(assertion, NS.dsig, 'Signature');
  const surReponse = enfants(racine, NS.dsig, 'Signature');
  if (surAssertion.length > 1 || surReponse.length > 1) throw new Rejet('signature-multiple');
  if (surAssertion.length === 1) return assertion;
  if (surReponse.length === 1) return racine;
  throw new Rejet('signature-absente');
}

function verifierSignature(signe: ElementXml, racine: ElementXml, pem: string): void {
  const signature = enfant(signe, NS.dsig, 'Signature') as ElementXml;
  const signedInfo = enfant(signature, NS.dsig, 'SignedInfo');
  const valeur = enfant(signature, NS.dsig, 'SignatureValue');
  if (!signedInfo || !valeur) throw new Rejet('signature');

  const methodeC14n = enfant(signedInfo, NS.dsig, 'CanonicalizationMethod');
  if (!methodeC14n || attribut(methodeC14n, 'Algorithm') !== EXC_C14N)
    throw new Rejet('transformation');
  const methodeSignature = enfant(signedInfo, NS.dsig, 'SignatureMethod');
  const hachageSignature =
    ALGORITHMES_SIGNATURE[attribut(methodeSignature ?? signedInfo, 'Algorithm') ?? ''];
  if (!methodeSignature || !hachageSignature) throw new Rejet('algorithme');

  const references = enfants(signedInfo, NS.dsig, 'Reference');
  if (references.length !== 1) throw new Rejet('reference');
  const reference = references[0] as ElementXml;

  // La référence désigne **l'élément qui porte la signature**, par son
  // identifiant, et cet identifiant n'apparaît qu'une fois dans le document.
  const id = attribut(signe, 'ID');
  if (!id || attribut(reference, 'URI') !== `#${id}`) throw new Rejet('reference');
  const homonymes = tousLesElements(racine).filter((e) => attribut(e, 'ID') === id);
  if (homonymes.length !== 1) throw new Rejet('identifiant-ambigu');

  // Transformations : exactement « enveloppée » puis « exclusive ».
  const transforms = enfant(reference, NS.dsig, 'Transforms');
  const liste = transforms ? enfants(transforms, NS.dsig, 'Transform') : [];
  if (
    liste.length !== 2 ||
    attribut(liste[0] as ElementXml, 'Algorithm') !== ENVELOPPEE ||
    attribut(liste[1] as ElementXml, 'Algorithm') !== EXC_C14N
  ) {
    throw new Rejet('transformation');
  }

  const methodeCondensat = enfant(reference, NS.dsig, 'DigestMethod');
  const hachageCondensat =
    ALGORITHMES_CONDENSAT[attribut(methodeCondensat ?? reference, 'Algorithm') ?? ''];
  if (!methodeCondensat || !hachageCondensat) throw new Rejet('algorithme');
  const condensatAttendu = enfant(reference, NS.dsig, 'DigestValue');
  if (!condensatAttendu) throw new Rejet('condensat');

  const rendu = canonicaliser(signe, {
    exclure: signature,
    prefixesInclusifs: prefixesInclusifs(liste[1] as ElementXml),
  });
  const calcule = createHash(hachageCondensat).update(rendu, 'utf8').digest();
  const recu = Buffer.from(texteDe(condensatAttendu).replace(/\s+/g, ''), 'base64');
  if (calcule.length !== recu.length || !timingSafeEqual(calcule, recu))
    throw new Rejet('condensat');

  let certificat: X509Certificate;
  try {
    certificat = new X509Certificate(pem);
  } catch {
    throw new Rejet('certificat');
  }
  const signedInfoCanonique = canonicaliser(signedInfo, {
    prefixesInclusifs: prefixesInclusifs(methodeC14n),
  });
  const octets = Buffer.from(texteDe(valeur).replace(/\s+/g, ''), 'base64');
  // Une clé que l'algorithme ne sait pas employer (un certificat Ed25519
  // configuré par erreur) fait lever `verify` : c'est un refus du
  // certificat, consigné comme tel, et non une exception brute à la
  // connexion.
  let valide: boolean;
  try {
    valide = verify(
      hachageSignature,
      Buffer.from(signedInfoCanonique, 'utf8'),
      certificat.publicKey,
      octets,
    );
  } catch {
    throw new Rejet('certificat');
  }
  if (!valide) throw new Rejet('signature');
}

function prefixesInclusifs(transform: ElementXml): string[] {
  const inclusifs = enfant(transform, EXC_C14N, 'InclusiveNamespaces');
  const liste = inclusifs ? attribut(inclusifs, 'PrefixList') : null;
  return liste ? liste.split(/\s+/).filter((p) => p !== '') : [];
}

function lireAssertion(assertion: ElementXml, attentes: AttentesSaml): IdentiteSaml {
  const maintenant = attentes.maintenant.getTime();
  const tolerance = TOLERANCE_HORLOGE_SSO_MS;

  const issuer = enfant(assertion, NS.assertion, 'Issuer');
  if (!issuer || texteDe(issuer) !== attentes.emetteur) throw new Rejet('emetteur');

  // Conditions : fenêtre de validité et audience (`CA-8`, assertion expirée).
  const conditions = enfant(assertion, NS.assertion, 'Conditions');
  if (!conditions) throw new Rejet('dates');
  if (!dansLaFenetre(conditions, maintenant, tolerance)) throw new Rejet('dates');
  const audiences = enfants(conditions, NS.assertion, 'AudienceRestriction').flatMap((r) =>
    enfants(r, NS.assertion, 'Audience').map(texteDe),
  );
  if (!audiences.includes(attentes.entityId)) throw new Rejet('audience');

  const sujet = enfant(assertion, NS.assertion, 'Subject');
  const nameId = sujet ? enfant(sujet, NS.assertion, 'NameID') : null;
  if (!sujet || !nameId || texteDe(nameId) === '') throw new Rejet('sujet-absent');

  // Confirmation « porteur » : destinataire, échéance et requête d'origine.
  const confirmee = enfants(sujet, NS.assertion, 'SubjectConfirmation').some((c) => {
    if (attribut(c, 'Method') !== CONFIRMATION_BEARER) return false;
    const donnees = enfant(c, NS.assertion, 'SubjectConfirmationData');
    if (!donnees) return false;
    const echeance = Date.parse(attribut(donnees, 'NotOnOrAfter') ?? '');
    return (
      attribut(donnees, 'Recipient') === attentes.acsUrl &&
      attribut(donnees, 'InResponseTo') === attentes.requestId &&
      Number.isFinite(echeance) &&
      maintenant < echeance + tolerance
    );
  });
  if (!confirmee) throw new Rejet('confirmation');

  return { sujet: texteDe(nameId), email: emailDe(assertion, nameId, attentes.attributEmail) };
}

function dansLaFenetre(conditions: ElementXml, maintenant: number, tolerance: number): boolean {
  const avant = attribut(conditions, 'NotBefore');
  const apres = attribut(conditions, 'NotOnOrAfter');
  if (apres === null) return false;
  const fin = Date.parse(apres);
  if (!Number.isFinite(fin) || maintenant >= fin + tolerance) return false;
  if (avant !== null) {
    const debut = Date.parse(avant);
    if (!Number.isFinite(debut) || maintenant < debut - tolerance) return false;
  }
  return true;
}

function emailDe(
  assertion: ElementXml,
  nameId: ElementXml,
  attributEmail: string | null,
): string | null {
  const valeurs = new Map<string, string>();
  for (const declaration of enfants(assertion, NS.assertion, 'AttributeStatement')) {
    for (const a of enfants(declaration, NS.assertion, 'Attribute')) {
      const nom = attribut(a, 'Name');
      const premiere = enfants(a, NS.assertion, 'AttributeValue')[0];
      if (nom && premiere && !valeurs.has(nom)) valeurs.set(nom, texteDe(premiere));
    }
  }
  if (attributEmail !== null) return valeurs.get(attributEmail) ?? null;
  const format = attribut(nameId, 'Format') ?? '';
  if (format.endsWith(':emailAddress')) return texteDe(nameId);
  for (const nom of ATTRIBUTS_EMAIL_USUELS) {
    const v = valeurs.get(nom);
    if (v) return v;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Certificat
// ---------------------------------------------------------------------------

export interface LectureCertificat {
  sujet: string;
  expireLe: Date;
  empreinte: string;
}

/** Lit un certificat PEM, ou `null` s'il ne se lit pas. */
export function lireCertificat(pem: string): LectureCertificat | null {
  try {
    const c = new X509Certificate(pem);
    return {
      sujet: c.subject.replace(/\n/g, ', '),
      expireLe: new Date(c.validTo),
      empreinte: c.fingerprint256,
    };
  } catch {
    return null;
  }
}
