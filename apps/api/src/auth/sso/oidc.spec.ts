import { createHash } from 'node:crypto';
import { TOLERANCE_HORLOGE_SSO_MS } from '@hrp/shared';
import {
  MAINTENANT_SSO,
  OIDC_PAR_DEFAUT,
  attentesOidc,
  chargeOidc,
  cleOidc,
  jetonOidc,
  type CleOidc,
} from '../../../test/sso-fixtures';
import {
  DELAI_FOURNISSEUR_MS,
  FournisseurInjoignable,
  clesDuFournisseur,
  departOidc,
  echangerCode,
  empreinte,
  jetonAleatoire,
  verifierJetonIdentite,
} from './oidc';

/**
 * OpenID Connect (`HRP-133`). La vérification du jeton d'identité est écrite
 * sur `node:crypto` : chaque règle refusante est éprouvée par un jeton
 * **correctement signé** dont un seul détail est faux. Aucun fournisseur
 * n'est appelé — `fetch` est remplacé par une doublure.
 */

const RSA = cleOidc('RSA', 'rsa-1');
const RSA_AUTRE = cleOidc('RSA', 'rsa-2');
const P256 = cleOidc('EC-P256', 'ec-256');
const P384 = cleOidc('EC-P384', 'ec-384');
const P521 = cleOidc('EC-P521', 'ec-521');
const JWKS = [RSA.jwk, P256.jwk, P384.jwk, P521.jwk];

const secondes = Math.floor(MAINTENANT_SSO.getTime() / 1000);
const tolerance = TOLERANCE_HORLOGE_SSO_MS / 1000;

const verifier = (
  jeton: string,
  cles: readonly Record<string, unknown>[] = JWKS,
  attentes = attentesOidc(),
) => verifierJetonIdentite(jeton, cles, attentes);

const rejet = (jeton: string, cles?: readonly Record<string, unknown>[]) => {
  const r = verifier(jeton, cles);
  return r.ok ? 'accepté' : r.rejet;
};

const avecCharge = (charge: Record<string, unknown>, cle: CleOidc = RSA): string =>
  jetonOidc({ cle, charge });

const b64 = (valeur: string): string => Buffer.from(valeur, 'utf8').toString('base64url');

describe('departOidc — PKCE, state et nonce', () => {
  const depart = departOidc({
    pointAutorisation: 'https://idp.exemple.test/autoriser?prompt=login',
    clientId: 'client-plateforme',
    redirectUri: 'https://plateforme.test/api/auth/sso/oidc/retour',
    state: 'etat-lie-au-navigateur',
  });
  const url = new URL(depart.url);

  it('demande un code, avec les portées openid et email', () => {
    expect(url.origin + url.pathname).toBe('https://idp.exemple.test/autoriser');
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client-plateforme');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://plateforme.test/api/auth/sso/oidc/retour',
    );
    expect(url.searchParams.get('scope')).toBe('openid email');
  });

  it('transmet le state reçu et un nonce tiré au hasard', () => {
    expect(depart.state).toBe('etat-lie-au-navigateur');
    expect(url.searchParams.get('state')).toBe('etat-lie-au-navigateur');
    expect(url.searchParams.get('nonce')).toBe(depart.nonce);
    expect(depart.nonce).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it('le défi est le SHA-256 du vérificateur, en S256 (RFC 7636)', () => {
    // 43 à 128 caractères non réservés (RFC 7636 §4.1).
    expect(depart.verificateur).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(depart.verificateur).digest('base64url'),
    );
    // Le vérificateur ne part jamais vers le fournisseur à l'aller.
    expect(depart.url).not.toContain(depart.verificateur);
  });

  it('tire un nonce et un vérificateur neufs à chaque départ', () => {
    const autre = departOidc({
      pointAutorisation: 'https://idp.exemple.test/autoriser',
      clientId: 'c',
      redirectUri: 'https://p.test/r',
      state: 's',
    });
    expect(autre.nonce).not.toBe(depart.nonce);
    expect(autre.verificateur).not.toBe(depart.verificateur);
  });
});

describe('verifierJetonIdentite — le jeton valide', () => {
  it('accepte un jeton RS256 et rend le sujet, l’adresse et sa vérification', () => {
    expect(verifier(jetonOidc({ cle: RSA }))).toEqual({
      ok: true,
      identite: {
        sujet: OIDC_PAR_DEFAUT.sujet,
        email: OIDC_PAR_DEFAUT.email,
        emailVerifie: true,
      },
    });
  });

  it.each([
    ['RS256', RSA],
    ['RS384', RSA],
    ['RS512', RSA],
    ['PS256', RSA],
    ['PS384', RSA],
    ['PS512', RSA],
    ['ES256', P256],
    ['ES384', P384],
    ['ES512', P521],
  ])('accepte %s', (alg, cle) => {
    expect(rejet(jetonOidc({ cle, alg }))).toBe('accepté');
  });

  it('sans kid, essaie toutes les clés de la bonne famille', () => {
    const jeton = jetonOidc({ cle: RSA, entete: { kid: undefined } });
    expect(rejet(jeton, [RSA_AUTRE.jwk, RSA.jwk])).toBe('accepté');
  });

  it('accepte une clé sans usage déclaré', () => {
    const { use: _use, ...sansUsage } = RSA.jwk;
    expect(rejet(jetonOidc({ cle: RSA }), [sansUsage])).toBe('accepté');
  });

  it('une clé illisible du jeu n’empêche pas la bonne d’être lue', () => {
    expect(rejet(jetonOidc({ cle: RSA }), [{ kty: 'RSA', kid: 'rsa-1' }, RSA.jwk])).toBe('accepté');
  });

  it('l’adresse non vérifiée est rendue, mais marquée comme telle', () => {
    for (const email_verified of [false, 'true', undefined]) {
      const r = verifier(avecCharge(chargeOidc({ email_verified })));
      expect(r).toMatchObject({ ok: true, identite: { emailVerifie: false } });
    }
  });

  it('pas d’adresse, ou une adresse qui n’est pas une chaîne : null', () => {
    expect(verifier(avecCharge(chargeOidc({ email: undefined })))).toMatchObject({
      identite: { email: null },
    });
    expect(verifier(avecCharge(chargeOidc({ email: 42 })))).toMatchObject({
      identite: { email: null },
    });
  });

  it('plusieurs audiences : accepté si la partie autorisée est ce client', () => {
    const charge = chargeOidc({
      aud: ['autre', OIDC_PAR_DEFAUT.clientId],
      azp: OIDC_PAR_DEFAUT.clientId,
    });
    expect(rejet(avecCharge(charge))).toBe('accepté');
    // Une seule audience en tableau : azp n'est pas exigé.
    expect(rejet(avecCharge(chargeOidc({ aud: [OIDC_PAR_DEFAUT.clientId] })))).toBe('accepté');
  });

  it('tolère deux minutes de décalage d’horloge sur exp, iat et nbf', () => {
    expect(rejet(avecCharge(chargeOidc({ exp: secondes - tolerance + 1 })))).toBe('accepté');
    expect(rejet(avecCharge(chargeOidc({ iat: secondes + tolerance })))).toBe('accepté');
    expect(rejet(avecCharge(chargeOidc({ nbf: secondes + tolerance })))).toBe('accepté');
    expect(rejet(avecCharge(chargeOidc({ nbf: secondes - 60 })))).toBe('accepté');
  });
});

describe('verifierJetonIdentite — forme', () => {
  it.each([
    ['deux morceaux', 'a.b'],
    ['quatre morceaux', 'a.b.c.d'],
    ['une chaîne vide', ''],
  ])('refuse %s', (_cas, jeton) => {
    expect(rejet(jeton)).toBe('jeton-mal-forme');
  });

  it('refuse un en-tête ou une charge illisibles', () => {
    const [entete, charge, signature] = jetonOidc({ cle: RSA }).split('.') as [
      string,
      string,
      string,
    ];
    expect(rejet(`${b64('{pas du json')}.${charge}.${signature}`)).toBe('jeton-mal-forme');
    expect(rejet(`${entete}.${b64('[1,2]')}.${signature}`)).toBe('jeton-mal-forme');
    expect(rejet(`${entete}.${b64('null')}.${signature}`)).toBe('jeton-mal-forme');
    expect(rejet(`${b64('"RS256"')}.${charge}.${signature}`)).toBe('jeton-mal-forme');
  });
});

describe('verifierJetonIdentite — algorithme et clé', () => {
  it('refuse « none », signature vide', () => {
    expect(rejet(jetonOidc({ cle: RSA, alg: 'none' }))).toBe('algorithme');
  });

  it.each(['HS256', 'HS384', 'HS512'])(
    'refuse %s — le secret du client n’est pas une clé de signature',
    (alg) => {
      const jeton = jetonOidc({ cle: RSA, entete: { alg } });
      expect(rejet(jeton)).toBe('algorithme');
    },
  );

  it('refuse un algorithme absent, inconnu ou mal typé', () => {
    expect(rejet(jetonOidc({ cle: RSA, entete: { alg: undefined } }))).toBe('algorithme');
    expect(rejet(jetonOidc({ cle: RSA, entete: { alg: 'EdDSA' } }))).toBe('algorithme');
    expect(rejet(jetonOidc({ cle: RSA, entete: { alg: 256 } }))).toBe('algorithme');
    expect(rejet(jetonOidc({ cle: RSA, entete: { alg: 'rs256' } }))).toBe('algorithme');
  });

  it('refuse un kid inconnu du point de clés', () => {
    expect(rejet(jetonOidc({ cle: RSA, entete: { kid: 'inconnu' } }))).toBe('cle-inconnue');
    expect(rejet(jetonOidc({ cle: RSA }), [])).toBe('cle-inconnue');
  });

  it('n’emploie pas une clé de chiffrement', () => {
    expect(rejet(jetonOidc({ cle: RSA }), [{ ...RSA.jwk, use: 'enc' }])).toBe('cle-inconnue');
  });

  it('n’emploie pas une clé d’une autre famille que l’algorithme', () => {
    // ES256 annoncé, seule une clé RSA porte ce kid.
    const jeton = jetonOidc({ cle: P256, alg: 'ES256', entete: { kid: 'rsa-1' } });
    expect(rejet(jeton)).toBe('cle-inconnue');
    expect(rejet(jetonOidc({ cle: RSA, entete: { kid: 'ec-256' } }))).toBe('cle-inconnue');
  });

  it('ignore une clé portée par le jeton lui-même (jwk, jku, x5u)', () => {
    // Un tiers signe avec sa clé et la joint à l'en-tête.
    const jeton = jetonOidc({
      cle: RSA_AUTRE,
      entete: {
        kid: 'rsa-1',
        jwk: RSA_AUTRE.jwk,
        jku: 'https://pirate.test/jwks',
        x5u: 'https://pirate.test/c',
      },
    });
    expect(rejet(jeton)).toBe('signature');
  });

  it('refuse une signature d’une autre clé portant le même kid', () => {
    expect(rejet(jetonOidc({ cle: RSA_AUTRE, entete: { kid: 'rsa-1' } }))).toBe('signature');
  });

  it('refuse une charge modifiée après la signature', () => {
    const [entete, , signature] = jetonOidc({ cle: RSA }).split('.') as [string, string, string];
    const falsifiee = b64(JSON.stringify(chargeOidc({ sub: 'admin' })));
    expect(rejet(`${entete}.${falsifiee}.${signature}`)).toBe('signature');
  });

  it('refuse un jeton RS256 présenté comme PS256 (algorithme permuté)', () => {
    const [, charge, signature] = jetonOidc({ cle: RSA, alg: 'RS256' }).split('.') as [
      string,
      string,
      string,
    ];
    const entete = b64(JSON.stringify({ alg: 'PS256', kid: 'rsa-1' }));
    expect(rejet(`${entete}.${charge}.${signature}`)).toBe('signature');
  });

  it('refuse une signature vide ou tronquée', () => {
    const [entete, charge, signature] = jetonOidc({ cle: P256, alg: 'ES256' }).split('.') as [
      string,
      string,
      string,
    ];
    expect(rejet(`${entete}.${charge}.`)).toBe('signature');
    expect(rejet(`${entete}.${charge}.${signature.slice(0, 20)}`)).toBe('signature');
  });

  it('refuse une signature ES256 vérifiée contre une courbe qui ne lui correspond pas', () => {
    // Même kid sur une clé P-384 : la vérification échoue sans lever.
    const jeton = jetonOidc({ cle: P256, alg: 'ES256' });
    expect(rejet(jeton, [{ ...P384.jwk, kid: 'ec-256' }])).toBe('signature');
  });
});

describe('verifierJetonIdentite — revendications', () => {
  it('refuse un autre émetteur', () => {
    expect(rejet(avecCharge(chargeOidc({ iss: 'https://pirate.test' })))).toBe('emetteur');
    expect(rejet(avecCharge(chargeOidc({ iss: undefined })))).toBe('emetteur');
  });

  it('refuse un jeton destiné à un autre client', () => {
    expect(rejet(avecCharge(chargeOidc({ aud: 'autre-client' })))).toBe('audience');
    expect(rejet(avecCharge(chargeOidc({ aud: undefined })))).toBe('audience');
    expect(rejet(avecCharge(chargeOidc({ aud: ['a', 'b'] })))).toBe('audience');
  });

  it('plusieurs audiences sans azp, ou azp d’un autre client : refusé', () => {
    const aud = ['autre', OIDC_PAR_DEFAUT.clientId];
    expect(rejet(avecCharge(chargeOidc({ aud })))).toBe('audience');
    expect(rejet(avecCharge(chargeOidc({ aud, azp: 'autre' })))).toBe('audience');
  });

  it('refuse un jeton expiré au-delà de la tolérance', () => {
    expect(rejet(avecCharge(chargeOidc({ exp: secondes - tolerance })))).toBe('dates');
    expect(rejet(avecCharge(chargeOidc({ exp: secondes - 3600 })))).toBe('dates');
  });

  it('refuse une échéance absente ou mal typée', () => {
    expect(rejet(avecCharge(chargeOidc({ exp: undefined })))).toBe('dates');
    expect(rejet(avecCharge(chargeOidc({ exp: String(secondes + 300) })))).toBe('dates');
  });

  it('refuse un jeton émis dans le futur, ou sans date d’émission', () => {
    expect(rejet(avecCharge(chargeOidc({ iat: secondes + tolerance + 1 })))).toBe('dates');
    expect(rejet(avecCharge(chargeOidc({ iat: undefined })))).toBe('dates');
  });

  it('refuse un jeton pas encore valide (nbf), ou un nbf mal typé', () => {
    expect(rejet(avecCharge(chargeOidc({ nbf: secondes + tolerance + 1 })))).toBe('dates');
    expect(rejet(avecCharge(chargeOidc({ nbf: 'maintenant' })))).toBe('dates');
  });

  it('refuse un nonce différent, ou absent — le jeton d’une autre tentative', () => {
    expect(rejet(avecCharge(chargeOidc({ nonce: 'autre-nonce' })))).toBe('nonce');
    expect(rejet(avecCharge(chargeOidc({ nonce: undefined })))).toBe('nonce');
  });

  it('refuse un sujet absent, vide ou mal typé', () => {
    expect(rejet(avecCharge(chargeOidc({ sub: undefined })))).toBe('sujet-absent');
    expect(rejet(avecCharge(chargeOidc({ sub: '' })))).toBe('sujet-absent');
    expect(rejet(avecCharge(chargeOidc({ sub: 12 })))).toBe('sujet-absent');
  });
});

describe('appels au fournisseur (doublure de fetch)', () => {
  let fetchSimule: jest.SpyInstance;

  beforeEach(() => {
    fetchSimule = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    fetchSimule.mockRestore();
  });

  const repondre = (corps: string, statut = 200): void => {
    fetchSimule.mockResolvedValueOnce(new Response(corps, { status: statut }));
  };

  const parametresEchange = {
    pointJeton: 'https://idp.exemple.test/jeton',
    clientId: 'client:plateforme',
    clientSecret: 's3cret&=+/',
    redirectUri: 'https://plateforme.test/retour',
    code: 'code-recu',
    verificateur: 'verificateur-pkce',
  };

  describe('echangerCode', () => {
    it('poste le code et le vérificateur, authentifié en client_secret_basic', async () => {
      repondre(JSON.stringify({ id_token: 'jeton.de.test', access_token: 'x' }));
      await expect(echangerCode(parametresEchange)).resolves.toBe('jeton.de.test');

      const [url, init] = fetchSimule.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://idp.exemple.test/jeton');
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      const entetes = init.headers as Record<string, string>;
      expect(entetes['content-type']).toBe('application/x-www-form-urlencoded');
      // Identifiants encodés en formulaire avant le Base64 (RFC 6749 §2.3.1).
      expect(
        Buffer.from((entetes.authorization ?? '').replace('Basic ', ''), 'base64').toString(),
      ).toBe('client%3Aplateforme:s3cret%26%3D%2B%2F');
      const corps = new URLSearchParams(init.body as string);
      expect(Object.fromEntries(corps)).toEqual({
        grant_type: 'authorization_code',
        code: 'code-recu',
        redirect_uri: 'https://plateforme.test/retour',
        code_verifier: 'verificateur-pkce',
      });
      // Le secret ne voyage jamais dans le corps.
      expect(init.body).not.toContain('s3cret');
    });

    it('refuse une réponse sans jeton d’identité', async () => {
      repondre(JSON.stringify({ access_token: 'x' }));
      await expect(echangerCode(parametresEchange)).rejects.toThrow('jeton d’identité absent');
      repondre(JSON.stringify({ id_token: 42 }));
      await expect(echangerCode(parametresEchange)).rejects.toBeInstanceOf(FournisseurInjoignable);
    });

    it('déclare le fournisseur injoignable sur un statut d’erreur', async () => {
      repondre('{"error":"invalid_grant"}', 400);
      await expect(echangerCode(parametresEchange)).rejects.toThrow('statut 400');
    });

    it('déclare le fournisseur injoignable sur une réponse illisible', async () => {
      repondre('<html>maintenance</html>');
      await expect(echangerCode(parametresEchange)).rejects.toThrow('réponse illisible');
    });

    it('refuse une réponse trop volumineuse avant de la lire', async () => {
      repondre(`"${'x'.repeat(512 * 1024)}"`);
      await expect(echangerCode(parametresEchange)).rejects.toThrow('réponse trop volumineuse');
    });

    it('nomme l’échec réseau sans en recopier le détail', async () => {
      const erreur = new Error('connect ECONNREFUSED 10.0.0.1:443');
      erreur.name = 'TimeoutError';
      fetchSimule.mockRejectedValueOnce(erreur);
      await expect(echangerCode(parametresEchange)).rejects.toThrow(
        'Fournisseur injoignable : TimeoutError',
      );
      fetchSimule.mockRejectedValueOnce('pas une erreur');
      await expect(echangerCode(parametresEchange)).rejects.toThrow(
        'Fournisseur injoignable : réseau',
      );
    });

    it('borne l’attente du fournisseur', () => {
      expect(DELAI_FOURNISSEUR_MS).toBe(10_000);
      const e = new FournisseurInjoignable('motif');
      expect(e.name).toBe('FournisseurInjoignable');
    });
  });

  describe('clesDuFournisseur', () => {
    it('lit le jeu de clés sans suivre de redirection et ne garde que des objets', async () => {
      repondre(JSON.stringify({ keys: [RSA.jwk, null, 'texte', 3, P256.jwk] }));
      const cles = await clesDuFournisseur('https://idp.exemple.test/jwks-1');
      expect(cles).toEqual([RSA.jwk, P256.jwk]);
      const [, init] = fetchSimule.mock.calls[0] as [string, RequestInit];
      expect(init.redirect).toBe('error');
    });

    it('garde le jeu en cache, et le relit quand on le force (kid inconnu)', async () => {
      const point = 'https://idp.exemple.test/jwks-2';
      repondre(JSON.stringify({ keys: [RSA.jwk] }));
      await clesDuFournisseur(point);
      await expect(clesDuFournisseur(point)).resolves.toEqual([RSA.jwk]);
      expect(fetchSimule).toHaveBeenCalledTimes(1);

      repondre(JSON.stringify({ keys: [RSA_AUTRE.jwk] }));
      await expect(clesDuFournisseur(point, true)).resolves.toEqual([RSA_AUTRE.jwk]);
      expect(fetchSimule).toHaveBeenCalledTimes(2);
    });

    it('relit le jeu une fois la durée de conservation passée', async () => {
      const point = 'https://idp.exemple.test/jwks-3';
      const horloge = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      try {
        repondre(JSON.stringify({ keys: [RSA.jwk] }));
        await clesDuFournisseur(point);
        horloge.mockReturnValue(1_000_000 + 10 * 60 * 1000);
        repondre(JSON.stringify({ keys: [P256.jwk] }));
        await expect(clesDuFournisseur(point)).resolves.toEqual([P256.jwk]);
        expect(fetchSimule).toHaveBeenCalledTimes(2);
      } finally {
        horloge.mockRestore();
      }
    });

    it('refuse un jeu de clés sans tableau keys', async () => {
      repondre(JSON.stringify({ cles: [] }));
      await expect(clesDuFournisseur('https://idp.exemple.test/jwks-4')).rejects.toThrow(
        'jeu de clés illisible',
      );
    });
  });
});

describe('jetonAleatoire et empreinte', () => {
  it('jetonAleatoire tire 256 bits en base64url, neufs à chaque appel', () => {
    const a = jetonAleatoire();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(jetonAleatoire()).not.toBe(a);
  });

  it('empreinte est le SHA-256 hexadécimal (vecteur FIPS 180-2 « abc »)', () => {
    expect(empreinte('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
