import { slugDepuisHote } from './tenant-resolver.service';

/**
 * Extraction du slug d'entreprise depuis l'en-tête `Host` (HRP-013).
 *
 * L'en-tête est une entrée non maîtrisée : il arrive tel que le client l'a
 * écrit. Ce qui en sort est confronté au motif de slug avant toute requête.
 */
const D = 'rh.exemple.tn';

describe('slugDepuisHote', () => {
  it('extrait le sous-domaine d’un hôte à trois étiquettes', () => {
    expect(slugDepuisHote('medina-textile.rh.exemple.tn', D)).toBe('medina-textile');
  });

  it('ignore le port', () => {
    expect(slugDepuisHote('medina-textile.rh.exemple.tn:4000', D)).toBe('medina-textile');
  });

  it('normalise la casse', () => {
    expect(slugDepuisHote('Medina-Textile.RH.Exemple.TN', D)).toBe('medina-textile');
  });

  /** En développement local, tout tient sur `localhost` : le slug vient du formulaire. */
  it('ne trouve rien sur localhost', () => {
    expect(slugDepuisHote('localhost', D)).toBeUndefined();
    expect(slugDepuisHote('localhost:3000', D)).toBeUndefined();
  });

  it('ne trouve rien sur un domaine apex', () => {
    expect(slugDepuisHote('exemple.tn', D)).toBeUndefined();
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
      expect(slugDepuisHote(hote, D)).toBeUndefined();
    },
  );

  it('ne trouve rien sur une adresse IPv6', () => {
    expect(slugDepuisHote('[::1]:4000', D)).toBeUndefined();
  });

  it.each(['www', 'api', 'app', 'admin'])(
    'ne prend pas le sous-domaine technique « %s » pour une entreprise',
    (sousDomaine) => {
      expect(slugDepuisHote(`${sousDomaine}.rh.exemple.tn`, D)).toBeUndefined();
    },
  );

  it('ne trouve rien sans en-tête', () => {
    expect(slugDepuisHote(undefined, D)).toBeUndefined();
    expect(slugDepuisHote('', D)).toBeUndefined();
  });

  /** Un hôte d'hébergeur à trois étiquettes n'est pas une entreprise. */
  it('ne trouve rien hors du domaine de la plateforme', () => {
    expect(slugDepuisHote('hrpapi-production.up.railway.app', D)).toBeUndefined();
    expect(slugDepuisHote('medina-textile.autre.tn', D)).toBeUndefined();
  });

  it('ne trouve rien sans domaine déclaré, quel que soit l’hôte', () => {
    expect(slugDepuisHote('hrpapi-production.up.railway.app', undefined)).toBeUndefined();
    expect(slugDepuisHote('medina-textile.rh.exemple.tn', undefined)).toBeUndefined();
  });

  it('ne prend pas deux étiquettes devant le domaine pour une entreprise', () => {
    expect(slugDepuisHote('a.medina-textile.rh.exemple.tn', D)).toBeUndefined();
  });
});
