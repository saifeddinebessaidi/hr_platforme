import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StockageLocal, chiffrer, dechiffrer } from './stockage';

/**
 * Chiffrement au repos et confinement des chemins (HRP-044, CA-1).
 */

const CLE = randomBytes(32);

describe('chiffrement', () => {
  it('rend le contenu d’origine', () => {
    const clair = Buffer.from('contrat de travail');
    expect(dechiffrer(chiffrer(clair, CLE), CLE).toString()).toBe('contrat de travail');
  });

  it('produit un chiffré différent à chaque fois', () => {
    // Le vecteur est tiré au hasard à chaque écriture : le réutiliser avec la
    // même clé casse GCM.
    const clair = Buffer.from('contrat');
    expect(chiffrer(clair, CLE).equals(chiffrer(clair, CLE))).toBe(false);
  });

  it('refuse un contenu altéré plutôt que de rendre n’importe quoi', () => {
    const enveloppe = chiffrer(Buffer.from('contrat'), CLE);
    enveloppe.writeUInt8(enveloppe.readUInt8(enveloppe.length - 1) ^ 0xff, enveloppe.length - 1);

    // C'est tout l'intérêt d'un chiffrement authentifié : sans lui,
    // l'altération passerait en silence.
    expect(() => dechiffrer(enveloppe, CLE)).toThrow();
  });

  it('refuse une clé qui n’est pas la bonne', () => {
    const enveloppe = chiffrer(Buffer.from('contrat'), CLE);
    expect(() => dechiffrer(enveloppe, randomBytes(32))).toThrow();
  });

  it('refuse une enveloppe tronquée', () => {
    expect(() => dechiffrer(Buffer.alloc(4), CLE)).toThrow(/tronqué/);
  });
});

describe('stockage local', () => {
  let racine: string;

  beforeEach(async () => {
    racine = await mkdtemp(join(tmpdir(), 'hrp-stockage-'));
  });

  afterEach(async () => {
    await rm(racine, { recursive: true, force: true });
  });

  it('écrit chiffré sur le disque et relit en clair (CA-1)', async () => {
    const stockage = new StockageLocal(racine, CLE);
    const cle = 'tenant/aa/employe_document/2026/f-1';

    await stockage.ecrire(cle, Buffer.from('contrat de travail'));

    // Ce qui est sur le disque n'est pas le contenu : une sauvegarde emportée
    // ne doit pas être un contrat lisible.
    const brut = await readFile(join(racine, cle));
    expect(brut.toString()).not.toContain('contrat');
    expect((await stockage.lire(cle)).toString()).toBe('contrat de travail');
  });

  it('supprime sans se plaindre d’un fichier absent', async () => {
    const stockage = new StockageLocal(racine, CLE);
    await expect(stockage.supprimer('tenant/aa/import/2026/absent')).resolves.toBeUndefined();
  });

  it('refuse une clé qui remonterait hors du dossier', async () => {
    const stockage = new StockageLocal(racine, CLE);

    await expect(stockage.ecrire('../evasion', Buffer.from('x'))).rejects.toThrow(/hors du/);
    await expect(stockage.lire('tenant/aa/../../../etc/passwd')).rejects.toThrow(/hors du/);
  });
});
