import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { MailQueueWorker } from './mail-queue.worker';
import { MailService } from './mail.service';
import type { MailTransport, RenderedEmail } from './mail.types';
import { MAX_ATTEMPTS } from './retry-policy';
import { FileMailTransport } from './transports/file-mail.transport';
import { lireExpediteur, ProviderMailTransport } from './transports/provider-mail.transport';

/**
 * File d'attente des courriels, éprouvée sur la base (HRP-029).
 */

/** Transport instrumenté : il enregistre ce qu'on lui remet et peut échouer. */
class TransportEspion implements MailTransport {
  readonly name = 'espion';
  readonly recus: RenderedEmail[] = [];
  echecs = 0;

  send(message: RenderedEmail): Promise<void> {
    if (this.echecs > 0) {
      this.echecs -= 1;
      return Promise.reject(new Error('fournisseur indisponible'));
    }
    this.recus.push(message);
    return Promise.resolve();
  }
}

describe('File de courriels — intégration', () => {
  const prisma = new PrismaService();
  const mail = new MailService(prisma);
  let transport: TransportEspion;
  let worker: MailQueueWorker;

  const compterFile = () => runWithoutTenant('contrôle', () => prisma.db.emailMessage.count({}));

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  beforeEach(async () => {
    await runWithoutTenant('nettoyage', () => prisma.db.emailMessage.deleteMany({}));
    transport = new TransportEspion();
    worker = new MailQueueWorker(prisma, transport);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  describe('mise en file', () => {
    it('enregistre le message rendu, pas le gabarit', async () => {
      await mail.enqueue({
        tenantId: TENANT_A,
        recipient: 'Alice@Exemple.TN ',
        template: 'invitation',
        vars: { prenom: 'Alice', entreprise: 'Entreprise A', lien: 'https://exemple.tn/a' },
      });

      const ligne = await runWithoutTenant('contrôle', () => prisma.db.emailMessage.findFirst({}));

      expect(ligne?.recipient).toBe('alice@exemple.tn'); // normalisée
      expect(ligne?.template).toBe('invitation');
      expect(ligne?.status).toBe('PENDING');
      expect(ligne?.attempts).toBe(0);
      expect(ligne?.subject).toContain('Entreprise A');
      expect(ligne?.bodyHtml).toContain('<html');
    });

    it('porte le tenant de l’appelant, et accepte l’absence de tenant', async () => {
      await mail.enqueue({
        tenantId: TENANT_A,
        recipient: 'a@exemple.tn',
        template: 'mot-de-passe-modifie',
        vars: { prenom: 'A', lien: 'https://exemple.tn/connexion' },
      });
      // Compte opérateur plateforme : aucun tenant (HRP-022).
      await mail.enqueue({
        tenantId: null,
        recipient: 'operateur@exemple.tn',
        template: 'mot-de-passe-modifie',
        vars: { prenom: 'O', lien: 'https://exemple.tn/connexion' },
      });

      const lignes = await runWithoutTenant('contrôle', () =>
        prisma.db.emailMessage.findMany({ select: { tenantId: true } }),
      );
      expect(lignes.map((l) => l.tenantId).sort()).toEqual([TENANT_A, null].sort());
    });
  });

  // CA-4 : un message par destinataire, aucune adresse partagée.
  describe('CA-4 — envoi groupé', () => {
    it('crée une ligne par destinataire', async () => {
      const destinataires = ['a@exemple.tn', 'b@exemple.tn', 'c@exemple.tn'];

      await mail.enqueueBulk(
        'notification-evaluation',
        TENANT_A,
        destinataires.map((recipient) => ({
          recipient,
          vars: { prenom: 'X', campagne: 'Revue 2026', lien: 'https://exemple.tn/p' },
        })),
      );

      expect(await compterFile()).toBe(3);
    });

    it('n’expose à aucun destinataire l’adresse des autres', async () => {
      const destinataires = ['alice@exemple.tn', 'bob@exemple.tn'];

      await mail.enqueueBulk(
        'notification-evaluation',
        TENANT_A,
        destinataires.map((recipient) => ({
          recipient,
          vars: { prenom: 'X', campagne: 'Revue 2026', lien: 'https://exemple.tn/p' },
        })),
      );
      await worker.processPending();

      expect(transport.recus).toHaveLength(2);
      for (const message of transport.recus) {
        const autres = destinataires.filter((adresse) => adresse !== message.recipient);
        for (const autre of autres) {
          expect(message.recipient).not.toContain(autre);
          expect(message.text).not.toContain(autre);
          expect(message.html).not.toContain(autre);
        }
      }
    });

    it('ne fait rien avec une liste vide', async () => {
      await expect(mail.enqueueBulk('invitation', TENANT_A, [])).resolves.toEqual([]);
      expect(await compterFile()).toBe(0);
    });
  });

  describe('envoi', () => {
    const mettreEnFile = () =>
      mail.enqueue({
        tenantId: TENANT_B,
        recipient: 'destinataire@exemple.tn',
        template: 'reinitialisation-mot-de-passe',
        vars: { prenom: 'Alice', lien: 'https://exemple.tn/r/abc', minutes: 60 },
      });

    it('remet le message au transport et le marque envoyé', async () => {
      await mettreEnFile();

      const bilan = await worker.processPending();
      expect(bilan).toEqual({ envoyes: 1, echoues: 0 });

      const ligne = await runWithoutTenant('contrôle', () => prisma.db.emailMessage.findFirst({}));
      expect(ligne?.status).toBe('SENT');
      expect(ligne?.sentAt).toBeInstanceOf(Date);
      expect(ligne?.attempts).toBe(1);
      expect(ligne?.lastError).toBeNull();
    });

    it('ne renvoie pas un message déjà envoyé', async () => {
      await mettreEnFile();
      await worker.processPending();
      await worker.processPending();

      expect(transport.recus).toHaveLength(1);
    });

    it('laisse en attente un message dont l’heure n’est pas venue', async () => {
      await mettreEnFile();
      const avant = new Date(Date.now() - 60_000);

      const bilan = await worker.processPending(avant);
      expect(bilan).toEqual({ envoyes: 0, echoues: 0 });
    });
  });

  // CA-1 : trois tentatives, attente croissante, puis abandon journalisé.
  describe('CA-1 — nouvelles tentatives', () => {
    const mettreEnFile = () =>
      mail.enqueue({
        tenantId: TENANT_A,
        recipient: 'destinataire@exemple.tn',
        template: 'invitation',
        vars: { prenom: 'Alice', entreprise: 'Entreprise A', lien: 'https://exemple.tn/i' },
      });

    it('reporte l’envoi après un échec, sans abandonner', async () => {
      await mettreEnFile();
      transport.echecs = 1;
      const debut = new Date();

      const bilan = await worker.processPending(debut);
      expect(bilan).toEqual({ envoyes: 0, echoues: 1 });

      const ligne = await runWithoutTenant('contrôle', () => prisma.db.emailMessage.findFirst({}));
      expect(ligne?.status).toBe('PENDING');
      expect(ligne?.attempts).toBe(1);
      expect(ligne?.lastError).toBe('fournisseur indisponible');
      expect(ligne?.nextAttemptAt.getTime()).toBeGreaterThan(debut.getTime());
    });

    it('finit par envoyer si le fournisseur se rétablit', async () => {
      await mettreEnFile();
      transport.echecs = 2;

      // Chaque passage se place après l'attente, comme le ferait la minuterie.
      let instant = new Date();
      for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
        await worker.processPending(instant);
        instant = new Date(instant.getTime() + 60 * 60_000);
      }

      expect(transport.recus).toHaveLength(1);
      const ligne = await runWithoutTenant('contrôle', () => prisma.db.emailMessage.findFirst({}));
      expect(ligne?.status).toBe('SENT');
      expect(ligne?.attempts).toBe(MAX_ATTEMPTS);
    });

    it('abandonne après trois échecs et conserve la ligne pour le diagnostic', async () => {
      await mettreEnFile();
      transport.echecs = MAX_ATTEMPTS;

      let instant = new Date();
      for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
        await worker.processPending(instant);
        instant = new Date(instant.getTime() + 60 * 60_000);
      }

      const ligne = await runWithoutTenant('contrôle', () => prisma.db.emailMessage.findFirst({}));
      expect(ligne?.status).toBe('FAILED');
      expect(ligne?.attempts).toBe(MAX_ATTEMPTS);
      expect(ligne?.lastError).toBe('fournisseur indisponible');

      // Un message abandonné ne repart pas tout seul.
      await worker.processPending(new Date(instant.getTime() + 24 * 60 * 60_000));
      expect(transport.recus).toHaveLength(0);
    });
  });

  // CA-2 : en développement, rien ne quitte la machine.
  describe('CA-2 — transport de développement', () => {
    let dossier: string;

    beforeEach(async () => {
      dossier = await mkdtemp(join(tmpdir(), 'hrp-mail-'));
    });

    afterEach(async () => {
      await rm(dossier, { recursive: true, force: true });
    });

    it('écrit le message sur le disque, en texte et en HTML', async () => {
      const fichierTransport = new FileMailTransport(dossier);
      await fichierTransport.send({
        recipient: 'alice@exemple.tn',
        subject: 'Votre accès à la plateforme RH',
        text: 'Bonjour Alice',
        html: '<html><body>Bonjour Alice</body></html>',
      });

      const fichiers = await readdir(dossier);
      expect(fichiers.filter((f) => f.endsWith('.txt'))).toHaveLength(1);
      expect(fichiers.filter((f) => f.endsWith('.html'))).toHaveLength(1);

      const texte = await readFile(
        join(dossier, fichiers.find((f) => f.endsWith('.txt')) as string),
        'utf8',
      );
      expect(texte).toContain('alice@exemple.tn');
      expect(texte).toContain('Bonjour Alice');
    });

    /**
     * Un dossier listé par un outil tiers, une capture d'écran ou un poste
     * partagé ne doit pas révéler qui a reçu quoi.
     */
    it('ne met pas l’adresse dans le nom du fichier', async () => {
      await new FileMailTransport(dossier).send({
        recipient: 'alice@exemple.tn',
        subject: 'Objet quelconque',
        text: 'corps',
        html: '<html></html>',
      });

      for (const fichier of await readdir(dossier)) {
        expect(fichier).not.toContain('alice');
        expect(fichier).not.toContain('@');
      }
    });

    describe('transport fournisseur (Brevo)', () => {
      const message = {
        recipient: 'alice@exemple.tn',
        subject: 'Objet',
        text: 'texte',
        html: '<p>html</p>',
      };
      const reponse = (status: number, corps: unknown = {}) =>
        new Response(JSON.stringify(corps), {
          status,
          headers: { 'content-type': 'application/json' },
        });

      it('refuse de se construire sans clé API : aucun envoi ne disparaît en silence', () => {
        expect(() => new ProviderMailTransport('', 'Plateforme RH <rh@exemple.tn>')).toThrow(
          /MAIL_API_KEY/,
        );
      });

      it('refuse un expéditeur illisible', () => {
        expect(() => new ProviderMailTransport('cle', 'pas une adresse')).toThrow(/MAIL_FROM/);
      });

      it('lit « Nom <adresse> » et l’adresse seule', () => {
        expect(lireExpediteur('Plateforme RH <rh@exemple.tn>')).toEqual({
          name: 'Plateforme RH',
          email: 'rh@exemple.tn',
        });
        expect(lireExpediteur('rh@exemple.tn')).toEqual({ email: 'rh@exemple.tn' });
      });

      it('envoie un message par destinataire, avec la clé en en-tête et la pièce jointe en base64', async () => {
        const appels: Array<[string, RequestInit]> = [];
        const transport = new ProviderMailTransport(
          'cle-secrete',
          'Plateforme RH <rh@exemple.tn>',
          (async (url: string, init: RequestInit) => {
            appels.push([url, init]);
            return reponse(201, { messageId: '<x>' });
          }) as unknown as typeof fetch,
        );

        await transport.send({
          ...message,
          pieceJointe: { nom: 'r.csv', type: 'text/csv', contenu: Buffer.from('a;b') },
        });

        expect(appels).toHaveLength(1);
        const [url, init] = appels[0] as [string, RequestInit];
        expect(url).toBe('https://api.brevo.com/v3/smtp/email');
        expect((init.headers as Record<string, string>)['api-key']).toBe('cle-secrete');
        const corps = JSON.parse(init.body as string);
        expect(corps.sender).toEqual({ name: 'Plateforme RH', email: 'rh@exemple.tn' });
        expect(corps.to).toEqual([{ email: 'alice@exemple.tn' }]);
        expect(corps.attachment).toEqual([
          { name: 'r.csv', content: Buffer.from('a;b').toString('base64') },
        ]);
      });

      it('lève sur un refus, sans recopier l’adresse dans l’erreur', async () => {
        const transport = new ProviderMailTransport('cle', 'rh@exemple.tn', (async () =>
          reponse(401, {
            code: 'unauthorized',
            message: 'Key not found for alice@exemple.tn',
          })) as unknown as typeof fetch);
        const erreur = await transport.send(message).catch((e: Error) => e);
        expect(erreur).toBeInstanceOf(Error);
        expect((erreur as Error).message).toBe("Brevo a refusé l'envoi (HTTP 401, unauthorized)");
        expect((erreur as Error).message).not.toContain('@');
      });
    });
  });
});
