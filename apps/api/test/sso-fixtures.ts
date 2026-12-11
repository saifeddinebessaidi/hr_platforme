import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import { canonicaliser } from '../src/auth/sso/c14n';
import type { AttentesOidc } from '../src/auth/sso/oidc';
import type { AttentesSaml } from '../src/auth/sso/saml';
import { analyserXml, attribut, tousLesElements, type ElementXml } from '../src/auth/sso/xml';

/**
 * Fabrique de réponses SAML signées et de jetons d'identité OIDC (`HRP-133`).
 *
 * Partagée par les suites du SSO : le module pur (`xml`, `c14n`, `saml`,
 * `oidc`) et les services de connexion et de configuration. Tout est produit
 * **sur le poste** par `node:crypto` ; aucun fournisseur n'est appelé.
 *
 * Les deux certificats ci-dessous sont **auto-signés, de test seulement**,
 * générés une fois par `openssl req -x509 -newkey rsa:2048 -days 36500` et
 * figés ici : `node:crypto` ne sait pas émettre de certificat X.509, et le
 * validateur exige un certificat (jamais une clé nue). Ils n'ouvrent rien
 * hors des tests.
 *
 * La signature est calculée avec la canonicalisation du module lui-même :
 * ce qui est éprouvé ici est le **validateur** (ce qu'il refuse, ce qu'il lit),
 * la conformité de la canonicalisation l'étant par des vecteurs écrits à la
 * main dans `c14n.spec.ts`.
 */

// ---------------------------------------------------------------------------
// Certificats et clés de test
// ---------------------------------------------------------------------------

/** Certificat du fournisseur configuré — celui qui fait foi. */
export const CERTIFICAT_IDP = `-----BEGIN CERTIFICATE-----
MIIDITCCAgmgAwIBAgIUSPagVHju3m98cMMfNe2D6EgeAfMwDQYJKoZIhvcNAQEL
BQAwHzEdMBsGA1UEAwwUZm91cm5pc3NldXItaWRwLnRlc3QwIBcNMjYxMjExMTcw
MDA0WhgPMjEyNjExMTcxNzAwMDRaMB8xHTAbBgNVBAMMFGZvdXJuaXNzZXVyLWlk
cC50ZXN0MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAktWfNNHQEzWq
KGtQ5ufkDf6aquTDWBbvyjU4zerMSDYZmQO7Hl3h0+uIyVT59Lzq3TJEPWJ9+XmW
fBKJoxD4oPztLaDgjo3w3uiEDaPYgJAQn43nPIt9Nz+Wm2L4fEU8qVgs7+37Kxc9
vOEku/y7TqpiSVFPHqroyPILGgbhyEzyDvSb2vYHQ2pwwmlCZ2+pXtfxYbr4ZZlQ
G7scJ/3AsVRn5RyRrDgPaJ8Gx+Y9eOTGNm0PSOnYT+BpwstOxv5O9T/xs/hZK0zr
km939yp9zx/Yrm+ILh8kTZHrOFt8L2cXXrDnRc7A6xJlrJNourI4NAR5/jTTANSZ
33QfLjmpvwIDAQABo1MwUTAdBgNVHQ4EFgQUsOng+e5kraX1zwyEgTZ2GlOGtB8w
HwYDVR0jBBgwFoAUsOng+e5kraX1zwyEgTZ2GlOGtB8wDwYDVR0TAQH/BAUwAwEB
/zANBgkqhkiG9w0BAQsFAAOCAQEAAMk3NScxmb05WLtDKmfvQx9fLxBo8jQLjfKN
bIBrDil7A6RIydurgUNIVsQgeVG5AiPttL4xuFzddxVzxTHvW6f8Bg+XUDhkGEej
qSFy8NGmgDWza3VI+cEbsQF6voD/UhIu+S6j2yW9F0aUPsKKFXh488dXHacRodBA
dPmRc360aiONoGP99SO4xInxJpm3+qrA4+H01EtNARYvTcuvle3XODOeMMrqsQCN
yI4xfKAK0hPXksrmBGA99WpXbjaXj3tJobdhbgnqcf4A+gilfsV540a5rjBnc6fm
hdS3mymFnYIxLGDB6mI5zjgQ+2riRiboXQ+eQWxR9hkdXUdHPg==
-----END CERTIFICATE-----`;

export const CLE_PRIVEE_IDP = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCS1Z800dATNaoo
a1Dm5+QN/pqq5MNYFu/KNTjN6sxINhmZA7seXeHT64jJVPn0vOrdMkQ9Yn35eZZ8
EomjEPig/O0toOCOjfDe6IQNo9iAkBCfjec8i303P5abYvh8RTypWCzv7fsrFz28
4SS7/LtOqmJJUU8equjI8gsaBuHITPIO9Jva9gdDanDCaUJnb6le1/FhuvhlmVAb
uxwn/cCxVGflHJGsOA9onwbH5j145MY2bQ9I6dhP4GnCy07G/k71P/Gz+FkrTOuS
b3f3Kn3PH9iub4guHyRNkes4W3wvZxdesOdFzsDrEmWsk2i6sjg0BHn+NNMA1Jnf
dB8uOam/AgMBAAECggEADQuSmfA8EsDVTcL/DIy0m7OvjRhG7KgZBLeGxPCj1pSL
4KbOtIt1uUy3Od/lVyODoERLgMKj24q8XmiNNuIWnMLr1X5yBOhCaqNwu/9/CCkE
eRBz51KjPMnW+RYpam0CTy9IysYzZugpMYM1Lshs4bfMhKQHKfvYM6Yha14KKC/f
aDGNZWnMz26/WeqaFphFfnwUFfpZnfEfeCokV0N2D4V3/3LpXtuGyw8cUA4l3Pp2
AYnm/5SWeFdVZEvBOve1ZWA9MQ+Wd8tIe2VlG6Uyb8/0v+TiLjNq/NKHUMzj7/Dz
gEB1XvVcx2nWY6Az+fBaOb50SFAABArIeMJuhIgnWQKBgQDH2dnorsaVy9LwstCu
QkL2Tvs2bsB2+ZKvrJm8DFq5cIaGkizVhBOKCPZ6gvY4/t1gspl7IQDfAVi+1nFq
HuLkWB5JonHn22GwJ1wNaTo2QzHGVt6RC163f/3M470ySv7CEH5R6Y2PoAyfv2ey
eeHH7bctn+JIEnqR95f6Nxvq6QKBgQC8Fpe9OHzQ41pwZr3L/0JIlW6RIjlrLwK3
riF2jrVIU1tuqSNy1FLKPqpEruDwtTHZBGm/Zgg7gLSR8a/N5M6GBhNdOQofpeLS
e3WHe7NhjYob7vvpp/JMNnCnGTs4Pyk+Go9IglH0pmGyE6j+EVCj41hxYJMHRNgm
kjGa0kk2ZwKBgQDEvAVSlHLzVXGy9ySM1rfahsevvvkCZg7rlwrD3pmVAVu8r7so
+VrOwKH62l8Onn5JSafjWQrlfQri2nFNWVhcFw7ByAM/jmwtH6HzpcnjTuR57lwt
BrdYBsxO3UYLc140pk3jzvlHEPQ8cgzf2jHUQYPYixMThfVZKhZW/9cguQKBgQCC
OWY/xV9txSu1zPy1w/rhhEy0QazdkAPiprZWfoH3HHeei46Wj3juvCppOWdWYS2t
IsgQk5U5lWfv8BUXicaPtp8rmTVwKgt8TaxW7IeLEFNB+doCsZwptjuTBf4heGGW
tQ7lVg1mRNg5UjFcDyL1BZATl5jUnI7HTcr4dYXpGwKBgFFdbVOLkzlhnI9nMLbW
Oo83kEuMOAk+gAVeMbkDULAIuBAdxRz7Voz+vnKg0qcIp7BRLfSJD/FugXcITAAW
qt2EPCMC0jKRCS0DD3YCx+pcX6JJidoYL1+wrA3TqM6ntS1JFlt5yZei57jX3/nN
6hYT1KiL0NWKYdFfENGs/LC3
-----END PRIVATE KEY-----`;

/** Un autre certificat : celui d'un tiers qui signerait avec sa propre clé. */
export const CERTIFICAT_AUTRE = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUROwlsl+FMOCLE6+huMWBVs8/S0cwDQYJKoZIhvcNAQEL
BQAwITEfMB0GA1UEAwwWZm91cm5pc3NldXItYXV0cmUudGVzdDAgFw0yNjEyMTEx
NzAwMDRaGA8yMTI2MTExNzE3MDAwNFowITEfMB0GA1UEAwwWZm91cm5pc3NldXIt
YXV0cmUudGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBALYkwO+x
7pcBJgCKoU2gwld5NjoTBNWeitvPLeS87MyeACpubYCZneaCYiadrHVmozU8+K6h
iC4dOyapvtp2vbEAEX5WIwNOEfpE5cChH5htQYrX0AZsBZglQkyfL1X46EvuwCAM
Xk/lG0t2lnJ5ZN/uaJlLDvHKWkmdgOzXW1xBoUg2CvWIyEzLxnaMc7uiiMUnezS2
rusxkVQjYhMmkUYastrxEyT2G/sCCQV2aXavkC5cJoWcAxrHZA734O2gqjqqD1Mv
JWQLtbbKKbxgZt3zeCV3MJjJwEYW2tPELEjIHs97P6VbcjlPrLHSfBhFyxWVBPXP
FAajmBaBS2GznGsCAwEAAaNTMFEwHQYDVR0OBBYEFEavkBeltaZY2QOoJ6AIAYiU
qHx4MB8GA1UdIwQYMBaAFEavkBeltaZY2QOoJ6AIAYiUqHx4MA8GA1UdEwEB/wQF
MAMBAf8wDQYJKoZIhvcNAQELBQADggEBAEM0WZ+BLMfbj6yrIVy0sw+rOknPkfsm
Dk5A9W/jFaAw1jTGGcU4eFsm698kgoyDdPVtCW9V2Y1U1qfAXRZDWQ8Rsy40q+Q5
ePWog2fX5PNRKhHVmnd8vc6TY4tHwI9OaPLUTrI+5xX9Mp39O5r7ulfAKlZJcX5t
f2Sx2zVWIHwjoFtNtH8FlzsDG67RD+vf+wnYSqh7lHYf472gLZY/XxxUk7HSTMAY
C/Jq56YqswX3R4veclUloiNIea3YvujnkWvRN358OqAiJOyGtXWM6mgGqLxHTai+
9QDcbmHl5uDjFy8OayIq8qfcbF/bPWvM3B0ytqLsayEuccyKCg/NB7I=
-----END CERTIFICATE-----`;

export const CLE_PRIVEE_AUTRE = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQC2JMDvse6XASYA
iqFNoMJXeTY6EwTVnorbzy3kvOzMngAqbm2AmZ3mgmImnax1ZqM1PPiuoYguHTsm
qb7adr2xABF+ViMDThH6ROXAoR+YbUGK19AGbAWYJUJMny9V+OhL7sAgDF5P5RtL
dpZyeWTf7miZSw7xylpJnYDs11tcQaFINgr1iMhMy8Z2jHO7oojFJ3s0tq7rMZFU
I2ITJpFGGrLa8RMk9hv7AgkFdml2r5AuXCaFnAMax2QO9+DtoKo6qg9TLyVkC7W2
yim8YGbd83gldzCYycBGFtrTxCxIyB7Pez+lW3I5T6yx0nwYRcsVlQT1zxQGo5gW
gUths5xrAgMBAAECggEAFViUVeL7662CRyD4C3FyJS866C5vbBuS+XS706lCdS51
JYPgiGg4ZZnVJ+JlojKfoO8e09RxcboSQxM0n0S4MWSpKC2vF8WP/M0TQfKAEeyH
+F4XbpE9TJndPb6QHRq5GqEF2huo9+MJQlxJAGxyon29u21c+IA2+ZagU+FfPx3s
3k113WydT2Id5RtCBEPGrffowOK0T5QzLZAwa1NikfWZYYVkvvb/hnrMbGwKCL56
9XkVlgJJwUKhjIeOU8Lo69aGM6X88fLWxoRZTgrErWrNtY6hovxOigXIIOyOuK+V
6uGbwW3ewTY85pX9SXIiLV8oHmLY1rDJIU0H3tWBkQKBgQD190VN6Gmc5aehDE6t
4jWanHSQwP1IxAhqnE9QKqmObxmq/qfleKBWatVg6DslB4+f6XczXCm7Rb5zj+Zp
i41ppbJnNrmAVihnYWGaGyUqpxZgV27YIjV6b+jf8NBWnnAo/0oQOT0NA3Wtk1u1
j1Rkw8bCWbRvYJzg/NSWRWuQ0QKBgQC9kvVdrY/e/cRkowQOSzmaKAM8jbUPN0Jk
GvWvXTQz4Aw8PIU7ddjdD/jUeHoQj7Sa/i5LCVHB2x8k9EpZyob0j9pXMasjXWPS
0Cm4mPI3SrJCG1Dzd0OtXnGBARgk4q4ATAh//8nLc3KiA6cX4b1mItS6DPKnqev9
V8PmdjaIewKBgQCkTmjicUXTxGnlIDaS25CZVrhbVkAcUq+YoBAvakBX4ImR+4km
thzNfZJKqPeRdeqQlUHGcmOCMUXXJqJxkQKHN2PkpN7oByX4YUn0yvtZ8cH125I1
GS0GPCmhJtnVcwNTr63HBqVswwniSJSzxSpIIavtekUZPb2uYdaVB4yicQKBgQCf
aCeysfM8ix7NkNYkPtUc73BpRq9tMAY/rvvQjgsLY+Zl8G4H5byJhpix8OyTaINx
oTLEHf4FiH/TzyeGAWsh0qTClR1XC3yZFDlA5Dsoi0MBm36iezMJYVUIKSdoPMQb
s9Oh7jB9R4KpAXFL/6IHdFp0Z9bTbWrnCRnNfLG2aQKBgQC2VnAf5ztETVab3Sta
F8vn4dW78KvE1oIl5zSbAYwAWU5CDzpiP6e9vb6ZF8YVE03cVBpIFhTfiss12spS
Gob8InvsfFr1yZGbGQnfQ/+1j+dNnOFYNaBTzL/VmtwHlRDylMWq2SyM8Duj1CnR
XR1Dl6tIxaOSXkspJ4VbyiCfrQ==
-----END PRIVATE KEY-----`;

/**
 * Certificat Ed25519 : une clé que la signature SAML retenue (`rsa-sha256/512`)
 * ne sait pas employer — pour éprouver ce que fait le validateur d’un
 * certificat configuré hors profil.
 */
export const CERTIFICAT_ED25519 = `-----BEGIN CERTIFICATE-----
MIIBXTCCAQ+gAwIBAgIUTfZeiKxCY9lOdBT9VKo+OPGZAcwwBQYDK2VwMCMxITAf
BgNVBAMMGGZvdXJuaXNzZXVyLWVkMjU1MTkudGVzdDAgFw0yNjEyMTExNzExNTJa
GA8yMTI2MTExNzE3MTE1MlowIzEhMB8GA1UEAwwYZm91cm5pc3NldXItZWQyNTUx
OS50ZXN0MCowBQYDK2VwAyEApXwDNZYjoxntYxgrMLYTb7BogzTB5kA2GXMts493
f3SjUzBRMB0GA1UdDgQWBBTSM1KJ+Pr913F+wqKRXWAe+1pTOTAfBgNVHSMEGDAW
gBTSM1KJ+Pr913F+wqKRXWAe+1pTOTAPBgNVHRMBAf8EBTADAQH/MAUGAytlcANB
AJ2EHdUgKYzIIRoLcwRNtDxm2fF0fFg8zHW5rF0XsjE6snX9by21A1TAl/SmmtYP
IorRlKnmAztCaQqep8S/1QM=
-----END CERTIFICATE-----`;

/** Retire l'en-tête, le pied et les sauts de ligne d'un PEM — pour `KeyInfo`. */
export function corpsPem(pem: string): string {
  return pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
}

// ---------------------------------------------------------------------------
// SAML
// ---------------------------------------------------------------------------

export const NS_SAML = {
  protocole: 'urn:oasis:names:tc:SAML:2.0:protocol',
  assertion: 'urn:oasis:names:tc:SAML:2.0:assertion',
  dsig: 'http://www.w3.org/2000/09/xmldsig#',
} as const;

export const ALGO = {
  rsaSha256: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  rsaSha512: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
  rsaSha1: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
  sha256: 'http://www.w3.org/2001/04/xmlenc#sha256',
  sha512: 'http://www.w3.org/2001/04/xmlenc#sha512',
  sha1: 'http://www.w3.org/2000/09/xmldsig#sha1',
  enveloppee: 'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
  excC14n: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  c14n: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
} as const;

const SUCCES = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';

/** Horloge de référence des suites SSO. */
export const MAINTENANT_SSO = new Date('2026-12-11T10:00:00.000Z');

export const SAML_PAR_DEFAUT = {
  emetteur: 'https://idp.exemple.test/metadata',
  entityId: 'https://plateforme.test/api/auth/sso/saml/entreprise/tenant-a',
  acsUrl: 'https://plateforme.test/api/auth/sso/saml/acs',
  requestId: '_requete0123456789abcdef',
  sujet: 'sujet-0001',
  email: 'alice@exemple.test',
} as const;

export function attentesSaml(surcharges: Partial<AttentesSaml> = {}): AttentesSaml {
  return {
    emetteur: SAML_PAR_DEFAUT.emetteur,
    certificat: CERTIFICAT_IDP,
    entityId: SAML_PAR_DEFAUT.entityId,
    acsUrl: SAML_PAR_DEFAUT.acsUrl,
    requestId: SAML_PAR_DEFAUT.requestId,
    attributEmail: null,
    maintenant: MAINTENANT_SSO,
    ...surcharges,
  };
}

export interface ConfirmationSaml {
  method?: string;
  recipient?: string | null;
  inResponseTo?: string | null;
  notOnOrAfter?: string | null;
}

export interface OptionsSignature {
  /** Clé privée PEM du signataire (par défaut, celle du fournisseur configuré). */
  cle?: string;
  algoSignature?: string;
  algoCondensat?: string;
  /** Algorithmes des transformations de la référence, dans l'ordre. */
  transforms?: readonly string[];
  /** Algorithme de `CanonicalizationMethod`. */
  c14nSignedInfo?: string;
  /** `PrefixList` posée sur la transformation exclusive de la référence. */
  prefixesInclusifs?: string;
  /** Certificat PEM glissé dans `KeyInfo` (le validateur doit l'ignorer). */
  keyInfo?: string;
  /** URI de la référence — par défaut `#<ID de l'élément signé>`. */
  uriReference?: string;
  /** Remplace le condensat calculé (base64). */
  condensat?: string;
}

export interface OptionsReponseSaml {
  version?: string | null;
  destination?: string | null;
  inResponseTo?: string | null;
  statut?: string | null;
  idReponse?: string;
  idAssertion?: string;
  emetteurReponse?: string | null;
  emetteur?: string | null;
  audiences?: readonly string[];
  /** `false` : pas de bloc `Conditions`. */
  conditions?: boolean;
  notBefore?: string | null;
  notOnOrAfter?: string | null;
  sujet?: string | null;
  formatSujet?: string | null;
  /** `null` : pas de `Subject` du tout. */
  subject?: boolean;
  confirmations?: readonly (ConfirmationSaml | 'sans-donnees')[];
  attributs?: Readonly<Record<string, string>>;
  /** Où porter la signature. */
  signer?: 'assertion' | 'reponse' | 'aucune';
  signature?: OptionsSignature;
  /** XML ajouté tel quel dans la réponse, après l'assertion (non signé). */
  apresAssertion?: string;
  /** XML ajouté tel quel dans l'assertion, à la fin (couvert par la signature). */
  dansAssertion?: string;
  /** Alteration appliquée au document **après** la signature. */
  alterer?: (xml: string) => string;
}

const iso = (decalageMs: number): string =>
  new Date(MAINTENANT_SSO.getTime() + decalageMs).toISOString();

function attr(nom: string, valeur: string | null | undefined): string {
  return valeur === null || valeur === undefined ? '' : ` ${nom}="${valeur}"`;
}

/** L'assertion, sans signature (la signature s'y insère après `Issuer`). */
function assertionXml(o: OptionsReponseSaml, signature: string): string {
  const id = o.idAssertion ?? '_assertion0001';
  const emetteur = o.emetteur === undefined ? SAML_PAR_DEFAUT.emetteur : o.emetteur;
  const sujet = o.sujet === undefined ? SAML_PAR_DEFAUT.sujet : o.sujet;
  const format =
    o.formatSujet === undefined
      ? 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent'
      : o.formatSujet;
  const confirmations = o.confirmations ?? [{}];
  const audiences = o.audiences ?? [SAML_PAR_DEFAUT.entityId];
  const attributs = o.attributs ?? { email: SAML_PAR_DEFAUT.email };

  const confXml = confirmations
    .map((c) => {
      if (c === 'sans-donnees') return `<saml:SubjectConfirmation Method="${BEARER}"/>`;
      const method = c.method ?? BEARER;
      const recipient = c.recipient === undefined ? SAML_PAR_DEFAUT.acsUrl : c.recipient;
      const irt = c.inResponseTo === undefined ? SAML_PAR_DEFAUT.requestId : c.inResponseTo;
      const nooa = c.notOnOrAfter === undefined ? iso(5 * 60_000) : c.notOnOrAfter;
      return (
        `<saml:SubjectConfirmation Method="${method}">` +
        `<saml:SubjectConfirmationData${attr('Recipient', recipient)}${attr('InResponseTo', irt)}${attr('NotOnOrAfter', nooa)}/>` +
        `</saml:SubjectConfirmation>`
      );
    })
    .join('');

  const subject =
    o.subject === false
      ? ''
      : `<saml:Subject>` +
        (sujet === null ? '' : `<saml:NameID${attr('Format', format)}>${sujet}</saml:NameID>`) +
        confXml +
        `</saml:Subject>`;

  const conditions =
    o.conditions === false
      ? ''
      : `<saml:Conditions${attr('NotBefore', o.notBefore === undefined ? iso(-60_000) : o.notBefore)}${attr(
          'NotOnOrAfter',
          o.notOnOrAfter === undefined ? iso(5 * 60_000) : o.notOnOrAfter,
        )}>` +
        `<saml:AudienceRestriction>${audiences.map((a) => `<saml:Audience>${a}</saml:Audience>`).join('')}</saml:AudienceRestriction>` +
        `</saml:Conditions>`;

  const declarations = Object.entries(attributs);
  const attributsXml =
    declarations.length === 0
      ? ''
      : `<saml:AttributeStatement>` +
        declarations
          .map(
            ([nom, valeur]) =>
              `<saml:Attribute Name="${nom}"><saml:AttributeValue>${valeur}</saml:AttributeValue></saml:Attribute>`,
          )
          .join('') +
        `</saml:AttributeStatement>`;

  return (
    `<saml:Assertion xmlns:saml="${NS_SAML.assertion}" ID="${id}" Version="2.0" IssueInstant="${iso(0)}">` +
    (emetteur === null ? '' : `<saml:Issuer>${emetteur}</saml:Issuer>`) +
    signature +
    subject +
    conditions +
    attributsXml +
    (o.dansAssertion ?? '') +
    `</saml:Assertion>`
  );
}

function reponseXml(o: OptionsReponseSaml, sigReponse: string, sigAssertion: string): string {
  const id = o.idReponse ?? '_reponse0001';
  const version = o.version === undefined ? '2.0' : o.version;
  const destination = o.destination === undefined ? SAML_PAR_DEFAUT.acsUrl : o.destination;
  const irt = o.inResponseTo === undefined ? SAML_PAR_DEFAUT.requestId : o.inResponseTo;
  const statut = o.statut === undefined ? SUCCES : o.statut;
  const emetteurReponse =
    o.emetteurReponse === undefined ? SAML_PAR_DEFAUT.emetteur : o.emetteurReponse;
  return (
    `<samlp:Response xmlns:samlp="${NS_SAML.protocole}" xmlns:saml="${NS_SAML.assertion}"` +
    ` ID="${id}"${attr('Version', version)} IssueInstant="${iso(0)}"${attr('Destination', destination)}${attr('InResponseTo', irt)}>` +
    (emetteurReponse === null ? '' : `<saml:Issuer>${emetteurReponse}</saml:Issuer>`) +
    sigReponse +
    (statut === null ? '' : `<samlp:Status><samlp:StatusCode Value="${statut}"/></samlp:Status>`) +
    assertionXml(o, sigAssertion) +
    (o.apresAssertion ?? '') +
    `</samlp:Response>`
  );
}

/**
 * Construit l'élément `ds:Signature` d'un élément déjà rendu (`cible`), en
 * signant sa forme canonique exclusive.
 */
export function signatureXml(cible: string, id: string, s: OptionsSignature = {}): string {
  const algoSignature = s.algoSignature ?? ALGO.rsaSha256;
  const algoCondensat = s.algoCondensat ?? ALGO.sha256;
  const transforms = s.transforms ?? [ALGO.enveloppee, ALGO.excC14n];
  const c14nSignedInfo = s.c14nSignedInfo ?? ALGO.excC14n;
  const hachageCondensat =
    algoCondensat === ALGO.sha512 ? 'sha512' : algoCondensat === ALGO.sha1 ? 'sha1' : 'sha256';
  const hachageSignature =
    algoSignature === ALGO.rsaSha512
      ? 'sha512'
      : algoSignature === ALGO.rsaSha1
        ? 'sha1'
        : 'sha256';

  const element = trouverParId(analyserXml(cible), id);
  const condensat =
    s.condensat ??
    createHash(hachageCondensat)
      .update(
        canonicaliser(element, {
          prefixesInclusifs: s.prefixesInclusifs ? s.prefixesInclusifs.split(' ') : [],
        }),
        'utf8',
      )
      .digest('base64');

  const transformsXml = transforms
    .map((t, rang) =>
      rang === transforms.length - 1 && s.prefixesInclusifs !== undefined && t === ALGO.excC14n
        ? `<ds:Transform Algorithm="${t}"><ec:InclusiveNamespaces xmlns:ec="${ALGO.excC14n}" PrefixList="${s.prefixesInclusifs}"/></ds:Transform>`
        : `<ds:Transform Algorithm="${t}"/>`,
    )
    .join('');
  const signedInfo =
    `<ds:SignedInfo xmlns:ds="${NS_SAML.dsig}">` +
    `<ds:CanonicalizationMethod Algorithm="${c14nSignedInfo}"/>` +
    `<ds:SignatureMethod Algorithm="${algoSignature}"/>` +
    `<ds:Reference URI="${s.uriReference ?? `#${id}`}">` +
    `<ds:Transforms>${transformsXml}</ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${algoCondensat}"/>` +
    `<ds:DigestValue>${condensat}</ds:DigestValue>` +
    `</ds:Reference>` +
    `</ds:SignedInfo>`;
  // En canonicalisation exclusive, le rendu de `SignedInfo` ne dépend que des
  // espaces de noms qu'il emploie : le lire seul donne le même rendu qu'en place.
  const signedInfoCanonique = canonicaliser(analyserXml(signedInfo));
  const valeur = sign(
    hachageSignature,
    Buffer.from(signedInfoCanonique, 'utf8'),
    createPrivateKey(s.cle ?? CLE_PRIVEE_IDP),
  ).toString('base64');

  const keyInfo =
    s.keyInfo === undefined
      ? ''
      : `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${corpsPem(s.keyInfo)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>`;
  return (
    `<ds:Signature xmlns:ds="${NS_SAML.dsig}">` +
    signedInfo.replace(` xmlns:ds="${NS_SAML.dsig}"`, '') +
    `<ds:SignatureValue>${valeur}</ds:SignatureValue>` +
    keyInfo +
    `</ds:Signature>`
  );
}

function trouverParId(racine: ElementXml, id: string): ElementXml {
  const element = tousLesElements(racine).find((e) => attribut(e, 'ID') === id);
  if (!element) throw new Error(`fixture : aucun élément d'ID ${id}`);
  return element;
}

/** La réponse SAML, en XML, signée selon `signer` (par défaut sur l'assertion). */
export function reponseSamlXml(o: OptionsReponseSaml = {}): string {
  const signer = o.signer ?? 'assertion';
  let xml: string;
  if (signer === 'aucune') {
    xml = reponseXml(o, '', '');
  } else if (signer === 'assertion') {
    const id = o.idAssertion ?? '_assertion0001';
    const sansSignature = assertionXml(o, '');
    xml = reponseXml(o, '', signatureXml(sansSignature, id, o.signature));
  } else {
    const id = o.idReponse ?? '_reponse0001';
    const sansSignature = reponseXml(o, '', '');
    xml = reponseXml(o, signatureXml(sansSignature, id, o.signature), '');
  }
  return o.alterer ? o.alterer(xml) : xml;
}

/** La réponse SAML telle que le navigateur la poste : Base64. */
export function reponseSamlBase64(o: OptionsReponseSaml = {}): string {
  return Buffer.from(reponseSamlXml(o), 'utf8').toString('base64');
}

// ---------------------------------------------------------------------------
// OIDC
// ---------------------------------------------------------------------------

export const OIDC_PAR_DEFAUT = {
  emetteur: 'https://idp.exemple.test',
  clientId: 'client-plateforme',
  nonce: 'nonce-de-test-0001',
  sujet: 'sujet-oidc-0001',
  email: 'alice@exemple.test',
} as const;

export function attentesOidc(surcharges: Partial<AttentesOidc> = {}): AttentesOidc {
  return {
    emetteur: OIDC_PAR_DEFAUT.emetteur,
    clientId: OIDC_PAR_DEFAUT.clientId,
    nonce: OIDC_PAR_DEFAUT.nonce,
    maintenant: MAINTENANT_SSO,
    ...surcharges,
  };
}

export interface CleOidc {
  privee: KeyObject;
  /** JWK publique, telle qu'un point de clés la publie. */
  jwk: Record<string, unknown>;
}

/** Une paire de clés de signature et sa JWK publique. */
export function cleOidc(type: 'RSA' | 'EC-P256' | 'EC-P384' | 'EC-P521', kid: string): CleOidc {
  const { privateKey, publicKey } =
    type === 'RSA'
      ? generateKeyPairSync('rsa', { modulusLength: 2048 })
      : generateKeyPairSync('ec', {
          namedCurve: type === 'EC-P256' ? 'P-256' : type === 'EC-P384' ? 'P-384' : 'P-521',
        });
  const jwk = {
    ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid,
    use: 'sig',
  };
  return { privee: privateKey, jwk };
}

const b64url = (valeur: unknown): string =>
  Buffer.from(JSON.stringify(valeur), 'utf8').toString('base64url');

/** La charge d'un jeton valide au regard de `attentesOidc()`. */
export function chargeOidc(surcharges: Record<string, unknown> = {}): Record<string, unknown> {
  const secondes = Math.floor(MAINTENANT_SSO.getTime() / 1000);
  return {
    iss: OIDC_PAR_DEFAUT.emetteur,
    aud: OIDC_PAR_DEFAUT.clientId,
    sub: OIDC_PAR_DEFAUT.sujet,
    iat: secondes - 30,
    exp: secondes + 300,
    nonce: OIDC_PAR_DEFAUT.nonce,
    email: OIDC_PAR_DEFAUT.email,
    email_verified: true,
    ...surcharges,
  };
}

/**
 * Un jeton d'identité signé. `alg` choisit l'algorithme annoncé **et** celui
 * de la signature, sauf pour `none` (signature vide).
 */
export function jetonOidc(params: {
  cle: CleOidc;
  alg?: string;
  charge?: Record<string, unknown>;
  entete?: Record<string, unknown>;
}): string {
  const alg = params.alg ?? 'RS256';
  const entete = { alg, typ: 'JWT', kid: params.cle.jwk['kid'], ...params.entete };
  const signe = `${b64url(entete)}.${b64url(params.charge ?? chargeOidc())}`;
  if (alg === 'none') return `${signe}.`;
  const hachage = `sha${alg.slice(2)}`;
  const donnees = Buffer.from(signe, 'ascii');
  let signature: Buffer;
  if (alg.startsWith('ES')) {
    signature = sign(hachage, donnees, { key: params.cle.privee, dsaEncoding: 'ieee-p1363' });
  } else if (alg.startsWith('PS')) {
    signature = sign(hachage, donnees, {
      key: params.cle.privee,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    });
  } else {
    signature = sign(hachage, donnees, params.cle.privee);
  }
  return `${signe}.${signature.toString('base64url')}`;
}

/** Clé publique d'une JWK — utile aux suites qui veulent comparer. */
export function clePubliqueDe(jwk: Record<string, unknown>): KeyObject {
  return createPublicKey({ key: jwk, format: 'jwk' } as unknown as Parameters<
    typeof createPublicKey
  >[0]);
}
