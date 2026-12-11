/**
 * Banc d'essai des services d'authentification unique (`HRP-133`).
 *
 * Un fournisseur d'identité **simulé sur le poste** : rien ne sort, aucun
 * appel réseau — les points OIDC sont interceptés par une doublure de
 * `fetch`, et les réponses SAML sont signées ici, avec une clé de test.
 *
 * Le certificat et sa clé ont été tirés une fois (`openssl req -x509`,
 * RSA 2048, vingt ans) et sont **propres aux tests** : ils ne signent rien
 * d'autre que les réponses fabriquées ci-dessous.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { EXC_C14N, canonicaliser } from '../src/auth/sso/c14n';
import { NS } from '../src/auth/sso/saml';
import { analyserXml, descendants, enfant, type ElementXml } from '../src/auth/sso/xml';

export const CERTIFICAT_IDP = `-----BEGIN CERTIFICATE-----
MIIDHTCCAgWgAwIBAgIUMMI9Th/q+Xt11NZO805vEQsbKbEwDQYJKoZIhvcNAQEL
BQAwHjEcMBoGA1UEAwwTaWRwLXRlc3QuZXhlbXBsZS50bjAeFw0yNjEyMTExNjU0
NDRaFw00NjEyMDYxNjU0NDRaMB4xHDAaBgNVBAMME2lkcC10ZXN0LmV4ZW1wbGUu
dG4wggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDApRvfCgByGC/NnWL+
MwxfGw0rpCJaEbvnBreiHSk/15pdZVWfTyee4mlJlqrb+z3gcnA0xeo5w6mK9EKs
mVzlFcVQPD2ukrbPteAQFVBXOYtK0T0z5aOCNZKM5mT+2JNO4rwV2EsqzMx9w0b7
5F8kIRQicpsuvRALyoP5QU6fIdGoAiIBmVN7qvaV5jFfXVYUDdGHhNx2dPECdySe
t7wCgl1VtCozPxNwVJ5qqnOOUaJNKIwf7OagLwsqvcK4yUSyzB8R69r+vR4rJNMN
EQI0lrbEV0AuRBgYRVV0sUlpCJptbPLdzbFbWuWL47rVibbqBcNh0ywzFxSZwV+0
VCq1AgMBAAGjUzBRMB0GA1UdDgQWBBQEE4BVUc4Zr9ePh6y/LeEZTMFZQDAfBgNV
HSMEGDAWgBQEE4BVUc4Zr9ePh6y/LeEZTMFZQDAPBgNVHRMBAf8EBTADAQH/MA0G
CSqGSIb3DQEBCwUAA4IBAQCnRsMCUJ3mLTgq4A80o9pSNV5NatgEEE3sV9sTA4nm
o/IU/sWAi6p4k//uw7QYbgDpHYnMHvAHtDieo+yFH2jO8KTYCOBLBNNUYn6v4dlV
QNBEtdoxQu2dUnWT+okcJYV8q3o7r0Cx4ryy1el0V/UFwdPu77uorP4WhTNUypIu
7E8InYsqr6lMITjUGOyiocKpuaeL3AOTxPx/BQwBIbp7Qnc7ryKAr27B4skip9A3
pAl1xRr1682q2YEeMgiF/z67rnkX6+DQUSiZzngWQcGWJ/a/eJtdtV9e1FyrVPb/
Tyg0Q1rmQqO6Ak2Mr5AVgOmwybFTDs+wj/KyyFj9gE8f
-----END CERTIFICATE-----`;

const CLE_IDP = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDApRvfCgByGC/N
nWL+MwxfGw0rpCJaEbvnBreiHSk/15pdZVWfTyee4mlJlqrb+z3gcnA0xeo5w6mK
9EKsmVzlFcVQPD2ukrbPteAQFVBXOYtK0T0z5aOCNZKM5mT+2JNO4rwV2EsqzMx9
w0b75F8kIRQicpsuvRALyoP5QU6fIdGoAiIBmVN7qvaV5jFfXVYUDdGHhNx2dPEC
dySet7wCgl1VtCozPxNwVJ5qqnOOUaJNKIwf7OagLwsqvcK4yUSyzB8R69r+vR4r
JNMNEQI0lrbEV0AuRBgYRVV0sUlpCJptbPLdzbFbWuWL47rVibbqBcNh0ywzFxSZ
wV+0VCq1AgMBAAECggEABQNW6BUudp7xVthWtuGKW8rhqxt55wjz8DqxGndyocNr
yYHlT5W4+iNkqiz7nxQDjnIT6upP4ncYaUdaw9CNhbWXvUiFXLlbJ1O8NAGbULBs
ku1tJQr/rVf/tgnEd4rtvGgIjR35iMXXDW/AirYCPCJd5S6Wd18lSiqX3WuJDvmA
AvuNt95NXeTgeCuidGkIfhogVWDqgekFKwgfTJrnD9vVmwedKEq4kLuYJ8u5LAy3
5XN3pgj2g7HEr7U5UiqDNaWehYTMvUG1Mua9CnfeTDXEWsbdf4HnG5t36SCScOoT
J8fVHdBiuB0GBUgVvfuLvBFv6AiBU+hPBz2cFFMc+QKBgQDgI8d1hZ+VdMwoUNuD
9JzFb0aZo0HTAXURmr078IMGmMwHsrj3x+YoRPsE9GYU+fSysULLmzofsy7ydQIQ
5589it58iIIEvpxQDqoyg8Se7DkaBT/VTG0Ky954qZ/NmhmPq9Ifx0pKf9kTNJK4
fx1CrGCbfj0YNbqwueJI91b5fQKBgQDcB0PwG6bldrpssO4c2rk5ZaBpfV/DOBnK
23rc80a1kuhwZtEWibzjZUS51vTA4rY8BuvaoxqYfkB5W/fozH+L94GHy+bDxBhh
cLZt9+FoNke8kCyUS0tusXoWG74TJW6mZ4pnKXOsO8Dyoaexrk6stw7sszoBqhRV
obSI3oJ7mQKBgQCjrT0Qsx2QVJRptHI48D4zZ0kVFMUSw3OsAWXDCaWFAbusu3Sb
bNzD92ufeKG7G7T3cL6oVJijYYQdBhkWIy6EEI7cPgtET7VyOONMtDC3JSWlvMOa
jY7rXWj+kE/kIm4cHor5Ld0wfiAVCEVEeX7ym1KI+iy/Ky1DtNpsEkLvOQKBgG3F
UiegJAumyCshuim7FV2FThpS6kvC2VtTVGCXHlfICx7IrNfJr+riwv7UNxdkA/a+
nTxe0w3xLsldELmcDKYPvRe6qk5QrrkuOlVyrYoISpHQe+0gA2oeMQKGpLV4n1N1
pJ8DFyp+RSzHaZpDlAym51M/t1jNOYffPOpr2D1BAoGBAJuLeowLSV2YdGs6kAGF
vFKgg5lWj9Eby89/XK5W53R6J8RLJNAvvn0ATQasty4XuHHpbf8rfXV3KQH2OoSx
qdj2tNBHIopowiE1pIN2e6HnOTOaks1F5drrxw+ASZLxHMc8l+Vwz6PYQSv8qxfr
98YLF97wjCBK/JdBXtGL68u4
-----END PRIVATE KEY-----`;

// ---------------------------------------------------------------------------
// SAML
// ---------------------------------------------------------------------------

export interface OptionsReponseSaml {
  emetteur: string;
  requestId: string;
  acsUrl: string;
  /** Audience : l'identifiant d'entité de la plateforme pour **une** entreprise. */
  audience: string;
  sujet: string;
  email?: string | null;
  maintenant?: Date;
  /** Modifie l'adresse **après** la signature : le condensat ne tient plus. */
  alterer?: boolean;
}

function echapper(valeur: string): string {
  return valeur
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;')
    .replace(/>/g, '&gt;');
}

/** Une réponse SAML dont l'assertion est signée par la clé de test, en Base64. */
export function reponseSamlSignee(options: OptionsReponseSaml): string {
  const maintenant = options.maintenant ?? new Date();
  const debut = new Date(maintenant.getTime() - 60_000).toISOString();
  const fin = new Date(maintenant.getTime() + 5 * 60_000).toISOString();
  const assertionId = `_a${randomBytes(10).toString('hex')}`;
  const reponseId = `_r${randomBytes(10).toString('hex')}`;
  const email = options.email ?? null;

  const signature =
    `<ds:Signature xmlns:ds="${NS.dsig}"><ds:SignedInfo>` +
    `<ds:CanonicalizationMethod Algorithm="${EXC_C14N}"/>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>` +
    `<ds:Reference URI="#${assertionId}"><ds:Transforms>` +
    `<ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/>` +
    `<ds:Transform Algorithm="${EXC_C14N}"/></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>` +
    `<ds:DigestValue>CONDENSAT</ds:DigestValue></ds:Reference></ds:SignedInfo>` +
    `<ds:SignatureValue>SIGNATURE</ds:SignatureValue></ds:Signature>`;

  const attributs =
    email === null
      ? ''
      : `<saml:AttributeStatement><saml:Attribute Name="email">` +
        `<saml:AttributeValue>${echapper(email)}</saml:AttributeValue>` +
        `</saml:Attribute></saml:AttributeStatement>`;

  const assertion =
    `<saml:Assertion xmlns:saml="${NS.assertion}" ID="${assertionId}" Version="2.0"` +
    ` IssueInstant="${maintenant.toISOString()}">` +
    `<saml:Issuer>${echapper(options.emetteur)}</saml:Issuer>` +
    signature +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified">` +
    `${echapper(options.sujet)}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData InResponseTo="${echapper(options.requestId)}"` +
    ` NotOnOrAfter="${fin}" Recipient="${echapper(options.acsUrl)}"/>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${debut}" NotOnOrAfter="${fin}">` +
    `<saml:AudienceRestriction><saml:Audience>${echapper(options.audience)}</saml:Audience>` +
    `</saml:AudienceRestriction></saml:Conditions>` +
    attributs +
    `</saml:Assertion>`;

  let xml =
    `<samlp:Response xmlns:samlp="${NS.protocole}" xmlns:saml="${NS.assertion}"` +
    ` ID="${reponseId}" Version="2.0" IssueInstant="${maintenant.toISOString()}"` +
    ` Destination="${echapper(options.acsUrl)}" InResponseTo="${echapper(options.requestId)}">` +
    `<saml:Issuer>${echapper(options.emetteur)}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    assertion +
    `</samlp:Response>`;

  // Condensat de l'assertion, signature exclue — la transformation « enveloppée ».
  const elements = (source: string) => {
    const racine = analyserXml(source);
    const a = descendants(racine, NS.assertion, 'Assertion')[0] as ElementXml;
    const s = enfant(a, NS.dsig, 'Signature') as ElementXml;
    return {
      assertion: a,
      signature: s,
      signedInfo: enfant(s, NS.dsig, 'SignedInfo') as ElementXml,
    };
  };
  const premier = elements(xml);
  const condensat = createHash('sha256')
    .update(canonicaliser(premier.assertion, { exclure: premier.signature }), 'utf8')
    .digest('base64');
  xml = xml.replace('CONDENSAT', condensat);

  const second = elements(xml);
  const valeur = sign(
    'sha256',
    Buffer.from(canonicaliser(second.signedInfo), 'utf8'),
    CLE_IDP,
  ).toString('base64');
  xml = xml.replace('SIGNATURE', valeur);

  if (options.alterer && email !== null) {
    xml = xml.replace(
      `<saml:AttributeValue>${echapper(email)}`,
      '<saml:AttributeValue>intrus@exemple.tn',
    );
  }
  return Buffer.from(xml, 'utf8').toString('base64');
}

/** L'identifiant de la requête d'authentification portée par une URL de redirection. */
export function idDeRequeteSaml(url: string): { id: string; xml: string; relayState: string } {
  const parsee = new URL(url);
  const brute = parsee.searchParams.get('SAMLRequest') ?? '';
  const xml = inflateRawSync(Buffer.from(brute, 'base64')).toString('utf8');
  const id = /\bID="([^"]+)"/.exec(xml)?.[1] ?? '';
  return { id, xml, relayState: parsee.searchParams.get('RelayState') ?? '' };
}

// ---------------------------------------------------------------------------
// OIDC
// ---------------------------------------------------------------------------

export interface CleOidc {
  kid: string;
  privee: KeyObject;
  /** La clé publique, telle qu'un point JWKS la publie. */
  jwk: Record<string, unknown>;
}

export function cleOidc(kid: string): CleOidc {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    kid,
    privee: privateKey,
    jwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' },
  };
}

/** Un jeton d'identité RS256 signé par la clé donnée. */
export function jetonIdentite(cle: CleOidc, charge: Record<string, unknown>): string {
  const b64 = (valeur: unknown) => Buffer.from(JSON.stringify(valeur)).toString('base64url');
  const entete = b64({ alg: 'RS256', kid: cle.kid, typ: 'JWT' });
  const corps = b64(charge);
  const signature = sign('sha256', Buffer.from(`${entete}.${corps}`), cle.privee).toString(
    'base64url',
  );
  return `${entete}.${corps}.${signature}`;
}

/** Une réponse HTTP JSON, telle que `fetch` la rendrait. */
export function reponseJson(corps: unknown, statut = 200): Response {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'content-type': 'application/json' },
  });
}
