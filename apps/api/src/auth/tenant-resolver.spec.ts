import { slugDepuisHote } from './tenant-resolver.service';

/**
 * Extraction du slug d'entreprise depuis l'en-tête `Host` (HRP-013).
 *
 * L'en-tête est une entrée non maîtrisée : il arrive tel que le client l'a
 * écrit. Ce qui en sort est confronté au motif de slug avant toute requête.
 */
describe('slugDepuisHote', () => {
  it('extrait le sous-domaine d’un hôte à trois étiquettes', () => {
    expect(slugDepuisHote('medina-textile.rh.exemple.tn')).toBe('medina-textile');
  });

  it('ignore le port', () => {
    expect(slugDepuisHote('medina-textile.rh.exemple.tn:4000')).toBe('medina-textile');
  });

  it('normalise la casse', () => {
    expect(slugDepuisHote('Medina-Textile.RH.Exemple.TN')).toBe('medina-textile');
  });

  /** En développement local, tout tient sur `localhost` : le slug vient du formulaire. */
  it('ne trouve rien sur localhost', () => {
    expect(slugDepuisHote('localhost')).toBeUndefined();
    expect(slugDepuisHote('localhost:3000')).toBeUndefined();
  });

  it('ne trouve rien sur un domaine apex', () => {
    expect(slugDepuisHote('exemple.tn')).toBeUndefined();
  });

  /**
   * `127.0.0.1` a quatre octets, pas quatre étiquettes : sans ce cas, l'hôte
   * donnerait le slug « 127 » et toute connexion servie par adresse IP —
   * les tests, une sonde, un proxy mal configuré — viserait une entreprise
   * inexistante.
   */
  it.each(['127.0.0.1', '127.0.0.1:4000', '192.168.1.10'])(
    'ne trouve rien sur l’adresse IPv4 « %s »',
    (hote) => {
      expect(slugDepuisHote(hote)).toBeUndefined();
    },
  );

  it('ne trouve rien sur une adresse IPv6', () => {
    expect(slugDepuisHote('[::1]:4000')).toBeUndefined();
  });

  it.each(['www', 'api', 'app', 'admin'])(
    'ne prend pas le sous-domaine technique « %s » pour une entreprise',
    (sousDomaine) => {
      expect(slugDepuisHote(`${sousDomaine}.rh.exemple.tn`)).toBeUndefined();
    },
  );

  it('ne trouve rien sans en-tête', () => {
    expect(slugDepuisHote(undefined)).toBeUndefined();
    expect(slugDepuisHote('')).toBeUndefined();
  });
});
