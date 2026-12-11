import { inflateRawSync } from 'node:zlib';
import { TOLERANCE_HORLOGE_SSO_MS } from '@hrp/shared';
import {
  ALGO,
  CERTIFICAT_AUTRE,
  CERTIFICAT_ED25519,
  CERTIFICAT_IDP,
  CLE_PRIVEE_AUTRE,
  MAINTENANT_SSO,
  NS_SAML,
  SAML_PAR_DEFAUT,
  attentesSaml,
  reponseSamlBase64,
  reponseSamlXml,
  type OptionsReponseSaml,
} from '../../../test/sso-fixtures';
import { NS, lireCertificat, requeteAuthentification, validerReponseSaml } from './saml';
import type { AttentesSaml } from './saml';

/**
 * Validation d'une réponse SAML (`HRP-133`, `CA-8`). Le validateur est écrit
 * à la main : chaque règle de refus est éprouvée par une réponse **signée
 * correctement** dont un seul détail est faux — sans quoi un refus pourrait
 * venir d'ailleurs que de la règle qu'on croit vérifier.
 */

const valider = (options: OptionsReponseSaml = {}, attentes: Partial<AttentesSaml> = {}) =>
  validerReponseSaml(reponseSamlBase64(options), attentesSaml(attentes));

const rejet = (options: OptionsReponseSaml = {}, attentes: Partial<AttentesSaml> = {}) => {
  const resultat = valider(options, attentes);
  return resultat.ok ? 'accepté' : resultat.rejet;
};

const base64 = (xml: string): string => Buffer.from(xml, 'utf8').toString('base64');
const iso = (decalageMs: number): string =>
  new Date(MAINTENANT_SSO.getTime() + decalageMs).toISOString();
const MINUTE = 60_000;

/** L'assertion signée telle qu'elle figure dans une réponse valide. */
const assertionDe = (xml: string): string =>
  /<saml:Assertion [\s\S]*<\/saml:Assertion>/.exec(xml)?.[0] ?? '';

describe('validerReponseSaml — la réponse valide', () => {
  it('accepte une assertion signée et rend le sujet et l’adresse', () => {
    expect(valider()).toEqual({
      ok: true,
      identite: { sujet: SAML_PAR_DEFAUT.sujet, email: SAML_PAR_DEFAUT.email },
    });
  });

  it('accepte une signature portée par la réponse entière', () => {
    expect(rejet({ signer: 'reponse' })).toBe('accepté');
  });

  it('accepte rsa-sha512 et un condensat sha512', () => {
    expect(
      rejet({ signature: { algoSignature: ALGO.rsaSha512, algoCondensat: ALGO.sha512 } }),
    ).toBe('accepté');
  });

  it('accepte une liste inclusive sur la transformation exclusive', () => {
    expect(rejet({ signature: { prefixesInclusifs: 'saml xs' } })).toBe('accepté');
  });

  it('accepte une réponse Base64 découpée en lignes', () => {
    const decoupee = reponseSamlBase64().replace(/(.{76})/g, '$1\r\n');
    expect(validerReponseSaml(decoupee, attentesSaml()).ok).toBe(true);
  });

  it('accepte une réponse sans attribut Destination', () => {
    expect(rejet({ destination: null })).toBe('accepté');
  });

  it('accepte une audience parmi plusieurs', () => {
    expect(rejet({ audiences: ['urn:autre', SAML_PAR_DEFAUT.entityId] })).toBe('accepté');
  });

  it('accepte une confirmation valide parmi d’autres qui ne le sont pas', () => {
    expect(rejet({ confirmations: [{ method: 'urn:holder-of-key' }, 'sans-donnees', {}] })).toBe(
      'accepté',
    );
  });

  it('tolère deux minutes de décalage d’horloge, pas davantage', () => {
    expect(TOLERANCE_HORLOGE_SSO_MS).toBe(2 * MINUTE);
    expect(rejet({ notOnOrAfter: iso(-MINUTE) })).toBe('accepté');
    expect(rejet({ notBefore: iso(MINUTE) })).toBe('accepté');
    expect(rejet({ notBefore: null })).toBe('accepté');
    expect(rejet({ confirmations: [{ notOnOrAfter: iso(-MINUTE) }] })).toBe('accepté');
  });
});

describe('validerReponseSaml — enveloppe et statut', () => {
  it('refuse un document qui n’est pas du XML admis (DTD)', () => {
    const xml = `<!DOCTYPE r [<!ENTITY x "y">]>${reponseSamlXml()}`;
    expect(validerReponseSaml(base64(xml), attentesSaml())).toEqual({
      ok: false,
      rejet: 'xml-invalide',
    });
  });

  it('refuse un document vide', () => {
    expect(validerReponseSaml('', attentesSaml())).toEqual({ ok: false, rejet: 'xml-invalide' });
  });

  it('refuse une racine qui n’est pas une réponse SAML', () => {
    expect(validerReponseSaml(base64('<Response/>'), attentesSaml())).toEqual({
      ok: false,
      rejet: 'racine-inattendue',
    });
    expect(validerReponseSaml(base64(assertionDe(reponseSamlXml())), attentesSaml())).toMatchObject(
      { rejet: 'racine-inattendue' },
    );
  });

  it('refuse une version autre que 2.0, ou absente', () => {
    expect(rejet({ version: '1.1' })).toBe('racine-inattendue');
    expect(rejet({ version: null })).toBe('racine-inattendue');
  });

  it('refuse une destination qui n’est pas notre point de retour', () => {
    expect(rejet({ destination: 'https://ailleurs.test/acs' })).toBe('destination');
  });

  it('refuse une réponse non sollicitée (InResponseTo absent) — pas de connexion initiée par le fournisseur', () => {
    expect(rejet({ inResponseTo: null })).toBe('reponse-a');
  });

  it('refuse une réponse à une autre requête', () => {
    expect(rejet({ inResponseTo: '_une-autre-requete' })).toBe('reponse-a');
    expect(rejet({}, { requestId: '_requete-courante' })).toBe('reponse-a');
  });

  it('refuse un statut autre que Success', () => {
    expect(rejet({ statut: 'urn:oasis:names:tc:SAML:2.0:status:Requester' })).toBe('statut-echec');
  });

  it('refuse une réponse sans statut, ou sans code de statut', () => {
    expect(rejet({ statut: null })).toBe('statut-echec');
    expect(
      rejet({
        alterer: (xml) => xml.replace(/<samlp:StatusCode [^>]*\/>/, ''),
      }),
    ).toBe('statut-echec');
  });
});

describe('validerReponseSaml — assertions et enveloppement', () => {
  it('refuse une assertion chiffrée', () => {
    expect(rejet({ apresAssertion: '<saml:EncryptedAssertion/>' })).toBe('assertion-chiffree');
  });

  it('refuse une réponse sans assertion', () => {
    expect(
      rejet({
        signer: 'aucune',
        alterer: (xml) => xml.replace(/<saml:Assertion [\s\S]*<\/saml:Assertion>/, ''),
      }),
    ).toBe('assertion-absente');
  });

  it('refuse plus d’une assertion', () => {
    const seconde =
      `<saml:Assertion ID="_seconde" Version="2.0">` +
      `<saml:Issuer>${SAML_PAR_DEFAUT.emetteur}</saml:Issuer></saml:Assertion>`;
    expect(rejet({ apresAssertion: seconde })).toBe('assertions-multiples');
  });

  it('enveloppement : l’assertion signée déplacée dans une extension, une fausse à sa place', () => {
    const fausse =
      `<saml:Assertion ID="_fausse" Version="2.0">` +
      `<saml:Issuer>${SAML_PAR_DEFAUT.emetteur}</saml:Issuer>` +
      `<saml:Subject><saml:NameID>admin</saml:NameID></saml:Subject></saml:Assertion>`;
    expect(
      rejet({
        alterer: (xml) => {
          const signee = assertionDe(xml);
          return xml.replace(signee, `<samlp:Extensions>${signee}</samlp:Extensions>${fausse}`);
        },
      }),
    ).toBe('assertions-multiples');
  });

  it('enveloppement : une assertion unique mais nichée ailleurs que sous la réponse', () => {
    expect(
      rejet({
        alterer: (xml) => {
          const signee = assertionDe(xml);
          return xml.replace(signee, `<samlp:Extensions>${signee}</samlp:Extensions>`);
        },
      }),
    ).toBe('assertions-multiples');
  });

  it('enveloppement : un second élément portant l’identifiant signé', () => {
    expect(rejet({ apresAssertion: '<samlp:Extensions ID="_assertion0001"/>' })).toBe(
      'identifiant-ambigu',
    );
    expect(
      rejet({ signer: 'reponse', apresAssertion: '<samlp:Extensions ID="_reponse0001"/>' }),
    ).toBe('identifiant-ambigu');
  });

  it('une réponse signée en entier ne laisse pas modifier l’assertion qu’elle contient', () => {
    expect(
      rejet({
        signer: 'reponse',
        alterer: (xml) => xml.replace(SAML_PAR_DEFAUT.sujet, 'admin'),
      }),
    ).toBe('condensat');
  });

  it('lit le sujet en entier malgré un commentaire inséré (injection de commentaire)', () => {
    // La canonicalisation exclut les commentaires : la signature reste
    // valide, et c'est la lecture qui doit rendre le texte complet plutôt
    // que son premier morceau.
    const resultat = valider({
      sujet: 'alice@exemple.test.pirate.test',
      alterer: (xml) =>
        xml.replace('alice@exemple.test.pirate.test', 'alice@exemple.test<!---->.pirate.test'),
    });
    expect(resultat).toMatchObject({
      ok: true,
      identite: { sujet: 'alice@exemple.test.pirate.test' },
    });
  });
});

describe('validerReponseSaml — signature', () => {
  it('refuse une réponse sans signature', () => {
    expect(rejet({ signer: 'aucune' })).toBe('signature-absente');
  });

  it('refuse deux signatures sur l’assertion, ou deux sur la réponse', () => {
    const doubler = (xml: string): string => {
      const signature = /<ds:Signature [\s\S]*<\/ds:Signature>/.exec(xml)?.[0] ?? '';
      return xml.replace(signature, signature + signature);
    };
    expect(rejet({ alterer: doubler })).toBe('signature-multiple');
    expect(rejet({ signer: 'reponse', alterer: doubler })).toBe('signature-multiple');
  });

  it('refuse une signature sans SignedInfo ou sans SignatureValue', () => {
    expect(
      rejet({ alterer: (xml) => xml.replace(/<ds:SignedInfo>[\s\S]*<\/ds:SignedInfo>/, '') }),
    ).toBe('signature');
    expect(
      rejet({
        alterer: (xml) => xml.replace(/<ds:SignatureValue>[\s\S]*<\/ds:SignatureValue>/, ''),
      }),
    ).toBe('signature');
  });

  it('refuse une canonicalisation autre qu’exclusive, ou absente', () => {
    expect(rejet({ signature: { c14nSignedInfo: ALGO.c14n } })).toBe('transformation');
    expect(
      rejet({ alterer: (xml) => xml.replace(/<ds:CanonicalizationMethod [^>]*\/>/, '') }),
    ).toBe('transformation');
  });

  it('refuse SHA-1, pour la signature comme pour le condensat', () => {
    expect(rejet({ signature: { algoSignature: ALGO.rsaSha1 } })).toBe('algorithme');
    expect(rejet({ signature: { algoCondensat: ALGO.sha1 } })).toBe('algorithme');
  });

  it('refuse une méthode de signature ou de condensat absente', () => {
    expect(rejet({ alterer: (xml) => xml.replace(/<ds:SignatureMethod [^>]*\/>/, '') })).toBe(
      'algorithme',
    );
    expect(rejet({ alterer: (xml) => xml.replace(/<ds:DigestMethod [^>]*\/>/, '') })).toBe(
      'algorithme',
    );
  });

  it('refuse plus d’une référence', () => {
    expect(
      rejet({
        alterer: (xml) => {
          const reference = /<ds:Reference [\s\S]*<\/ds:Reference>/.exec(xml)?.[0] ?? '';
          return xml.replace(reference, reference + reference);
        },
      }),
    ).toBe('reference');
  });

  it('refuse une référence qui ne désigne pas l’élément portant la signature', () => {
    expect(rejet({ signature: { uriReference: '#_reponse0001' } })).toBe('reference');
    expect(rejet({ signature: { uriReference: '' } })).toBe('reference');
  });

  it('refuse un élément signé sans identifiant', () => {
    expect(rejet({ alterer: (xml) => xml.replace(' ID="_assertion0001"', '') })).toBe('reference');
  });

  it('refuse toute autre suite de transformations', () => {
    expect(rejet({ signature: { transforms: [ALGO.excC14n] } })).toBe('transformation');
    expect(rejet({ signature: { transforms: [ALGO.excC14n, ALGO.enveloppee] } })).toBe(
      'transformation',
    );
    expect(rejet({ signature: { transforms: [ALGO.enveloppee, ALGO.c14n] } })).toBe(
      'transformation',
    );
    expect(
      rejet({ signature: { transforms: [ALGO.enveloppee, ALGO.excC14n, ALGO.excC14n] } }),
    ).toBe('transformation');
    expect(
      rejet({ alterer: (xml) => xml.replace(/<ds:Transforms>[\s\S]*<\/ds:Transforms>/, '') }),
    ).toBe('transformation');
  });

  it('refuse un condensat absent', () => {
    expect(
      rejet({ alterer: (xml) => xml.replace(/<ds:DigestValue>[\s\S]*<\/ds:DigestValue>/, '') }),
    ).toBe('condensat');
  });

  it('refuse un contenu modifié après la signature', () => {
    expect(
      rejet({ alterer: (xml) => xml.replace(SAML_PAR_DEFAUT.email, 'admin@exemple.test') }),
    ).toBe('condensat');
  });

  it('refuse un condensat d’une autre longueur sans le comparer', () => {
    expect(rejet({ signature: { condensat: 'AAAA' } })).toBe('condensat');
  });

  it('refuse une signature dont la valeur ne correspond pas', () => {
    expect(
      rejet({
        alterer: (xml) =>
          xml.replace(
            /<ds:SignatureValue>([A-Za-z0-9+/])/,
            (_t, c: string) => `<ds:SignatureValue>${c === 'A' ? 'B' : 'A'}`,
          ),
      }),
    ).toBe('signature');
  });

  it('refuse un SignedInfo modifié après la signature (algorithme permuté)', () => {
    expect(
      rejet({
        signature: { algoSignature: ALGO.rsaSha256 },
        alterer: (xml) => xml.replace(ALGO.rsaSha256, ALGO.rsaSha512),
      }),
    ).toBe('signature');
  });

  it('le certificat est celui de la configuration, jamais celui de KeyInfo', () => {
    // Un tiers signe avec sa clé et glisse son certificat dans KeyInfo.
    expect(rejet({ signature: { cle: CLE_PRIVEE_AUTRE, keyInfo: CERTIFICAT_AUTRE } })).toBe(
      'signature',
    );
    // Le fournisseur configuré signe, un autre certificat traîne dans KeyInfo : rien n'y est lu.
    expect(rejet({ signature: { keyInfo: CERTIFICAT_AUTRE } })).toBe('accepté');
  });

  it('refuse une réponse signée par le fournisseur quand un autre certificat est configuré', () => {
    expect(rejet({}, { certificat: CERTIFICAT_AUTRE })).toBe('signature');
  });

  it('un certificat configuré hors profil (Ed25519) est un refus du certificat, pas une exception', () => {
    // `verify('sha256', …)` lève sur une clé Ed25519 : l'erreur est rendue
    // comme un refus consigné, et rien n'est jamais accepté.
    expect(rejet({}, { certificat: CERTIFICAT_ED25519 })).toBe('certificat');
  });

  it('refuse un certificat configuré illisible', () => {
    expect(rejet({}, { certificat: 'pas un certificat' })).toBe('certificat');
  });
});

describe('validerReponseSaml — contenu de l’assertion', () => {
  it('refuse un émetteur absent ou inattendu', () => {
    expect(rejet({ emetteur: null })).toBe('emetteur');
    expect(rejet({ emetteur: 'https://autre-idp.test' })).toBe('emetteur');
  });

  it('l’émetteur lu est celui de l’assertion signée, pas celui de la réponse', () => {
    expect(rejet({ emetteurReponse: 'https://autre-idp.test' })).toBe('accepté');
  });

  it('refuse une assertion sans conditions, ou sans échéance', () => {
    expect(rejet({ conditions: false })).toBe('dates');
    expect(rejet({ notOnOrAfter: null })).toBe('dates');
  });

  it('refuse une assertion expirée au-delà de la tolérance', () => {
    expect(rejet({ notOnOrAfter: iso(-3 * MINUTE) })).toBe('dates');
    expect(rejet({ notOnOrAfter: iso(-2 * MINUTE) })).toBe('dates');
  });

  it('refuse une assertion pas encore valide au-delà de la tolérance', () => {
    expect(rejet({ notBefore: iso(3 * MINUTE) })).toBe('dates');
  });

  it('refuse des dates illisibles', () => {
    expect(rejet({ notOnOrAfter: 'demain' })).toBe('dates');
    expect(rejet({ notBefore: 'hier' })).toBe('dates');
  });

  it('refuse une audience qui n’est pas la nôtre — une assertion émise pour une autre entreprise', () => {
    expect(
      rejet({ audiences: ['https://plateforme.test/api/auth/sso/saml/entreprise/tenant-b'] }),
    ).toBe('audience');
    expect(rejet({ audiences: [] })).toBe('audience');
    expect(
      rejet({}, { entityId: 'https://plateforme.test/api/auth/sso/saml/entreprise/tenant-b' }),
    ).toBe('audience');
  });

  it('refuse une assertion sans sujet, sans NameID ou au NameID vide', () => {
    expect(rejet({ subject: false })).toBe('sujet-absent');
    expect(rejet({ sujet: null })).toBe('sujet-absent');
    expect(rejet({ sujet: '' })).toBe('sujet-absent');
  });

  it('refuse une confirmation qui n’est pas « porteur »', () => {
    expect(
      rejet({ confirmations: [{ method: 'urn:oasis:names:tc:SAML:2.0:cm:sender-vouches' }] }),
    ).toBe('confirmation');
    expect(rejet({ confirmations: [] })).toBe('confirmation');
  });

  it('refuse une confirmation sans données', () => {
    expect(rejet({ confirmations: ['sans-donnees'] })).toBe('confirmation');
  });

  it('refuse une confirmation pour un autre destinataire ou une autre requête', () => {
    expect(rejet({ confirmations: [{ recipient: 'https://ailleurs.test/acs' }] })).toBe(
      'confirmation',
    );
    expect(rejet({ confirmations: [{ recipient: null }] })).toBe('confirmation');
    expect(rejet({ confirmations: [{ inResponseTo: '_autre' }] })).toBe('confirmation');
    expect(rejet({ confirmations: [{ inResponseTo: null }] })).toBe('confirmation');
  });

  it('refuse une confirmation sans échéance, échue ou illisible', () => {
    expect(rejet({ confirmations: [{ notOnOrAfter: null }] })).toBe('confirmation');
    expect(rejet({ confirmations: [{ notOnOrAfter: iso(-3 * MINUTE) }] })).toBe('confirmation');
    expect(rejet({ confirmations: [{ notOnOrAfter: 'jamais' }] })).toBe('confirmation');
  });
});

describe('validerReponseSaml — adresse électronique', () => {
  const email = (options: OptionsReponseSaml, attributEmail: string | null = null) => {
    const resultat = valider(options, { attributEmail });
    if (!resultat.ok) throw new Error(`refusé : ${resultat.rejet}`);
    return resultat.identite.email;
  };

  it('lit l’attribut configuré, et lui seul', () => {
    expect(
      email({ attributs: { courriel: 'c@exemple.test', email: 'e@x.test' } }, 'courriel'),
    ).toBe('c@exemple.test');
    expect(email({ attributs: { email: 'e@x.test' } }, 'courriel')).toBeNull();
  });

  it('prend le NameID quand son format est une adresse', () => {
    expect(
      email({
        sujet: 'bob@exemple.test',
        formatSujet: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        attributs: { email: 'autre@exemple.test' },
      }),
    ).toBe('bob@exemple.test');
  });

  it('essaie ensuite les noms usuels, dans l’ordre, en sautant une valeur vide', () => {
    expect(email({ formatSujet: null, attributs: { mail: 'm@exemple.test' } })).toBe(
      'm@exemple.test',
    );
    expect(email({ attributs: { mail: 'm@exemple.test', email: '' } })).toBe('m@exemple.test');
    expect(
      email({
        attributs: {
          'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress': 'w@exemple.test',
        },
      }),
    ).toBe('w@exemple.test');
  });

  it('rend null sans aucune adresse', () => {
    expect(email({ attributs: {} })).toBeNull();
    expect(email({ attributs: { nom: 'Alice' } })).toBeNull();
  });

  it('garde la première valeur d’un attribut répété, et ignore les attributs incomplets', () => {
    const supplement =
      `<saml:AttributeStatement>` +
      `<saml:Attribute Name="email"><saml:AttributeValue>second@x.test</saml:AttributeValue></saml:Attribute>` +
      `<saml:Attribute Name="mail"/>` +
      `<saml:Attribute><saml:AttributeValue>sans-nom@x.test</saml:AttributeValue></saml:Attribute>` +
      `</saml:AttributeStatement>`;
    expect(email({ attributs: { email: 'premier@x.test' }, dansAssertion: supplement })).toBe(
      'premier@x.test',
    );
    expect(email({ attributs: {}, dansAssertion: supplement })).toBe('second@x.test');
  });
});

describe('requeteAuthentification', () => {
  const maintenant = new Date('2026-12-11T10:00:00.000Z');
  const requete = requeteAuthentification({
    pointConnexion: 'https://idp.exemple.test/sso?tenant=a&x=1',
    entityId: 'https://plateforme.test/saml/entreprise/<"&>',
    acsUrl: 'https://plateforme.test/acs?a=1&b="2"',
    relayState: 'etat-opaque',
    maintenant,
  });
  const url = new URL(requete.url);
  const xml = inflateRawSync(
    Buffer.from(url.searchParams.get('SAMLRequest') ?? '', 'base64'),
  ).toString('utf8');

  it('tire un identifiant XML aléatoire, qui commence par un souligné', () => {
    expect(requete.id).toMatch(/^_[0-9a-f]{40}$/);
    expect(
      requeteAuthentification({
        ...{
          pointConnexion: 'https://i.test/',
          entityId: 'e',
          acsUrl: 'a',
          relayState: 'r',
          maintenant,
        },
      }).id,
    ).not.toBe(requete.id);
  });

  it('conserve les paramètres du point de connexion et ajoute la requête et le RelayState', () => {
    expect(url.origin + url.pathname).toBe('https://idp.exemple.test/sso');
    expect(url.searchParams.get('tenant')).toBe('a');
    expect(url.searchParams.get('RelayState')).toBe('etat-opaque');
  });

  it('produit une AuthnRequest lisible par notre propre lecteur, valeurs échappées', () => {
    expect(xml).toContain(`ID="${requete.id}"`);
    expect(xml).toContain(`IssueInstant="${maintenant.toISOString()}"`);
    expect(xml).toContain('Destination="https://idp.exemple.test/sso?tenant=a&amp;x=1"');
    expect(xml).toContain(
      'AssertionConsumerServiceURL="https://plateforme.test/acs?a=1&amp;b=&quot;2&quot;"',
    );
    expect(xml).toContain(
      '<saml:Issuer>https://plateforme.test/saml/entreprise/&lt;&quot;&amp;&gt;</saml:Issuer>',
    );
    expect(xml).toContain('urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST');
    expect(xml).toContain(`xmlns:samlp="${NS.protocole}"`);
  });
});

describe('lireCertificat', () => {
  it('lit le sujet, l’échéance et l’empreinte d’un certificat PEM', () => {
    const lecture = lireCertificat(CERTIFICAT_IDP);
    expect(lecture?.sujet).toBe('CN=fournisseur-idp.test');
    expect(lecture?.expireLe.getUTCFullYear()).toBe(2126);
    expect(lecture?.empreinte).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(lireCertificat(CERTIFICAT_AUTRE)?.empreinte).not.toBe(lecture?.empreinte);
  });

  it('rend null pour ce qui ne se lit pas', () => {
    expect(lireCertificat('pas un certificat')).toBeNull();
    expect(lireCertificat('')).toBeNull();
  });
});

describe('espaces de noms', () => {
  it('les constantes du module sont celles de la norme', () => {
    expect(NS).toEqual(NS_SAML);
  });
});
