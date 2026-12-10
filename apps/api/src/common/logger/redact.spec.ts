import { REDACTED, isSensitiveKey, maskEmail, redact } from './redact';

// HRP-008, CA-1 : mot de passe, salaire et numéro d'identité sont masqués.
describe('redact', () => {
  it('masque les champs sensibles au premier niveau', () => {
    expect(redact({ email: 'a@b.tn', password: 'secret', nom: 'Benali' })).toEqual({
      email: REDACTED,
      password: REDACTED,
      nom: 'Benali',
    });
  });

  it('masque en profondeur, dans un objet imbriqué', () => {
    const entree = {
      requete: {
        corps: {
          employe: {
            nom: 'Benali',
            salaire: 48000,
            contact: { email: 'a@b.tn', telephone: '+216 20 000 000' },
          },
        },
      },
    };

    expect(redact(entree)).toEqual({
      requete: {
        corps: {
          employe: {
            nom: 'Benali',
            salaire: REDACTED,
            contact: { email: REDACTED, telephone: REDACTED },
          },
        },
      },
    });
  });

  it('masque à l’intérieur d’un tableau', () => {
    expect(redact([{ cin: '12345678' }, { cin: '87654321' }])).toEqual([
      { cin: REDACTED },
      { cin: REDACTED },
    ]);
  });

  it('reconnaît les variantes de casse et de séparateur', () => {
    expect(isSensitiveKey('motDePasse')).toBe(true);
    expect(isSensitiveKey('mot_de_passe')).toBe(true);
    expect(isSensitiveKey('MOT-DE-PASSE')).toBe(true);
    expect(isSensitiveKey('Authorization')).toBe(true);
    expect(isSensitiveKey('departement')).toBe(false);
  });

  it('masque la chaîne de connexion à la base', () => {
    const sortie = redact({ databaseUrl: 'postgresql://u:p@localhost/hrp_dev' }) as Record<
      string,
      unknown
    >;
    expect(sortie['databaseUrl']).toBe(REDACTED);
  });

  it('coupe les cycles plutôt que de faire échouer la journalisation', () => {
    const cyclique: Record<string, unknown> = { nom: 'racine' };
    cyclique['soi'] = cyclique;
    expect(redact(cyclique)).toEqual({ nom: 'racine', soi: '[cycle]' });
  });

  it('réduit une erreur à son nom et son message, sans trace d’exécution', () => {
    const sortie = redact({ error: new Error('échec') }) as Record<string, unknown>;
    expect(sortie['error']).toEqual({ name: 'Error', message: 'échec' });
  });

  it('laisse les valeurs simples intactes', () => {
    expect(redact('texte')).toBe('texte');
    expect(redact(42)).toBe(42);
    expect(redact(null)).toBeNull();
  });

  /**
   * CA-5 de `HRP-029` : l'adresse du destinataire est masquée dans les
   * journaux. Assez pour reconnaître un envoi dans une file, pas assez pour
   * reconstituer l'adresse ; le domaine est gardé, c'est lui qui sert au
   * diagnostic d'un rejet.
   */
  describe('maskEmail', () => {
    it('ne laisse que la première et la dernière lettre, et le domaine', () => {
      expect(maskEmail('alice@exemple.tn')).toBe('a***e@exemple.tn');
    });

    it('masque aussi une partie locale très courte', () => {
      expect(maskEmail('ab@exemple.tn')).toBe('a***@exemple.tn');
      expect(maskEmail('a@exemple.tn')).toBe('a***@exemple.tn');
    });

    it('ne rend jamais l’adresse complète', () => {
      for (const adresse of ['alice@exemple.tn', 'jean.dupont@medina-textile.tn']) {
        expect(maskEmail(adresse)).not.toBe(adresse);
      }
    });

    it('masque entièrement une valeur qui n’est pas une adresse', () => {
      expect(maskEmail('pas-une-adresse')).toBe(REDACTED);
      expect(maskEmail('@exemple.tn')).toBe(REDACTED);
    });
  });

  it('masque le destinataire d’un courriel journalisé', () => {
    const sortie = redact({ recipient: 'alice@exemple.tn', to: 'bob@exemple.tn' }) as Record<
      string,
      unknown
    >;
    expect(sortie['recipient']).toBe(REDACTED);
    expect(sortie['to']).toBe(REDACTED);
  });
});
