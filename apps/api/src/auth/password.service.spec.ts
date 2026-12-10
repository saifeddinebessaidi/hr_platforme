import { ApiException } from '../common/errors/api-exception';
import { PASSWORD_MIN_LENGTH, PasswordService } from './password.service';

describe('PasswordService', () => {
  const service = new PasswordService();
  const correct = 'un-mot-de-passe-acceptable';

  // CA-3 : un mot de passe trop court est refusé, avec un message explicite.
  describe('politique', () => {
    it('refuse un mot de passe de moins de 12 caractères', () => {
      const manquements = service.checkPolicy('court');
      expect(manquements).toEqual([
        { field: 'password', rule: 'too_small', params: { minimum: PASSWORD_MIN_LENGTH } },
      ]);
    });

    it('accepte exactement 12 caractères', () => {
      expect(service.checkPolicy('a'.repeat(PASSWORD_MIN_LENGTH))).toEqual([]);
    });

    it('refuse une entrée démesurée, qui serait un déni de service bon marché', () => {
      expect(service.checkPolicy('a'.repeat(10_000))[0]).toMatchObject({ rule: 'too_big' });
    });

    it('lève une erreur de validation au hachage d’un mot de passe trop court', async () => {
      await expect(service.hash('court')).rejects.toThrow(ApiException);
    });

    it('n’inclut pas le mot de passe dans l’erreur', async () => {
      await expect(service.hash('secret123')).rejects.toThrow(
        expect.not.objectContaining({ message: expect.stringContaining('secret123') }) as never,
      );
    });
  });

  // CA-1 : seule une empreinte Argon2id est conservée.
  describe('hachage', () => {
    it('produit une empreinte Argon2id au format PHC', async () => {
      const empreinte = await service.hash(correct);
      expect(empreinte).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    });

    it('ne contient jamais le mot de passe en clair', async () => {
      const empreinte = await service.hash(correct);
      expect(empreinte).not.toContain(correct);
    });

    it('produit deux empreintes différentes pour le même mot de passe', async () => {
      const [a, b] = await Promise.all([service.hash(correct), service.hash(correct)]);
      expect(a).not.toBe(b); // sel aléatoire
    });
  });

  describe('vérification', () => {
    it('accepte le bon mot de passe', async () => {
      const empreinte = await service.hash(correct);
      await expect(service.verify(empreinte, correct)).resolves.toBe(true);
    });

    it('refuse un mot de passe faux', async () => {
      const empreinte = await service.hash(correct);
      await expect(service.verify(empreinte, 'un-autre-mot-de-passe')).resolves.toBe(false);
    });

    it('renvoie false sur une empreinte illisible, sans lever', async () => {
      await expect(service.verify('pas-une-empreinte', correct)).resolves.toBe(false);
    });
  });
});
