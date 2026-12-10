import { describe, expect, it } from 'vitest';
import { LOGIN_PASSWORD_MAX_LENGTH, loginSchema, tenantSlugSchema } from './login.schema';

/**
 * Validation du formulaire de connexion (HRP-013, CA-5).
 *
 * Le même schéma valide le corps côté API et type le formulaire côté web :
 * ces tests valent donc pour les deux.
 */
describe('loginSchema', () => {
  const valide = { email: 'alice@exemple.tn', password: 'mot-de-passe-valide' };

  it('accepte une adresse et un mot de passe', () => {
    expect(loginSchema.safeParse(valide).success).toBe(true);
  });

  it('accepte un slug d’entreprise facultatif', () => {
    const resultat = loginSchema.safeParse({ ...valide, entreprise: 'medina-textile' });
    expect(resultat.success).toBe(true);
  });

  it('refuse une adresse mal formée', () => {
    expect(loginSchema.safeParse({ ...valide, email: 'pas-une-adresse' }).success).toBe(false);
  });

  it('refuse un mot de passe vide', () => {
    expect(loginSchema.safeParse({ ...valide, password: '' }).success).toBe(false);
  });

  /**
   * La politique de composition n'est **pas** appliquée à la connexion :
   * la rappeler ici renseignerait un attaquant sur les règles en vigueur, et
   * empêcherait un compte antérieur à un durcissement de se connecter pour
   * corriger son mot de passe.
   */
  it('accepte un mot de passe court, la politique ne s’applique qu’à la création', () => {
    expect(loginSchema.safeParse({ ...valide, password: 'court' }).success).toBe(true);
  });

  it('borne la longueur du mot de passe, Argon2 hachant l’entrée entière', () => {
    const tropLong = 'a'.repeat(LOGIN_PASSWORD_MAX_LENGTH + 1);
    expect(loginSchema.safeParse({ ...valide, password: tropLong }).success).toBe(false);
  });
});

describe('tenantSlugSchema', () => {
  it.each(['medina-textile', 'atlas2', 'a1'])('accepte « %s »', (slug) => {
    expect(tenantSlugSchema.safeParse(slug).success).toBe(true);
  });

  it.each(['-debut', 'fin-', 'deux--tirets', 'avec espace', 'accentué', 'a'])(
    'refuse « %s »',
    (slug) => {
      expect(tenantSlugSchema.safeParse(slug).success).toBe(false);
    },
  );

  /**
   * La normalisation précède la vérification du motif : une entreprise saisie
   * en majuscules doit se connecter, pas recevoir une erreur de format.
   */
  it('normalise la casse et les espaces de bord', () => {
    expect(tenantSlugSchema.parse('  Medina-Textile  ')).toBe('medina-textile');
  });
});
