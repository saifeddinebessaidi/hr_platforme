import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { ERROR_CODES, QUOTA_APPELS_SERVICE, REFUS_PAIE } from '@hrp/shared';
import type { NextFunction, Request, Response } from 'express';
import { lastValueFrom, of, throwError } from 'rxjs';
import { QUOTA_JETON_PAR_FENETRE } from '../common/rate-limit/limite-debit.decorator';
import { ApiException } from '../common/errors/api-exception';
import type { AuditService } from '../common/audit/audit.service';
import type { NotificationService } from '../notifications/notification.service';
import type { PopulationService } from '../workflow/population.service';
import { AppelServiceInterceptor } from './appel-service.interceptor';
import { csvPaie, nomFichierPaie } from './csv-paie';
import { domainesFermes, ecrireCurseur, lireCurseur } from './elements-paie.service';
import {
  AppelDeService,
  genererJeton,
  jetonBienForme,
  jetonPresente,
  type AppelantService,
} from './jeton-service';
import { JetonServiceMiddleware } from './jeton-service.middleware';
import type { JetonsServiceService } from './jetons-service.service';
import type { ElementsPaieService } from './elements-paie.service';
import {
  JetonsServiceController,
  PaieController,
  ServicePaieController,
} from './integrations.controller';

/**
 * Intégration paie (`HRP-134`), sans base : la forme d'un jeton, le curseur
 * du flux, et ce que le middleware et l'intercepteur décident quand le
 * chemin d'intégration ne sait pas les mettre en défaut — un flot de jetons
 * faux depuis une même adresse, une erreur qui n'est pas une `ApiException`,
 * une alerte qui ne part pas.
 */

const APPELANT: AppelantService = {
  jetonId: 'jeton-1',
  tenantId: 'tenant-1',
  nom: 'Paie',
  perimetres: ['paie.lecture'],
  tenantStatus: 'ACTIVE',
  modulesActifs: ['conges', 'primes'],
};

describe('HRP-134 — forme d’un jeton de service', () => {
  it('tire une valeur préfixée dont l’empreinte SHA-256 seule se stocke (CA-2)', () => {
    const { valeur, empreinte, indice } = genererJeton();
    expect(jetonBienForme(valeur)).toBe(true);
    expect(empreinte).toMatch(/^[0-9a-f]{64}$/u);
    expect(valeur.startsWith(`hrp_svc_${indice}`)).toBe(true);
    expect(genererJeton().valeur).not.toBe(valeur);
    expect(jetonBienForme('hrp_svc_court')).toBe(false);
  });

  it('refuse un périmètre hors de la liste fermée dès la déclaration de route (CA-3)', () => {
    expect(() => AppelDeService('paie.ecriture' as 'paie.lecture')).toThrow(
      /Périmètre de jeton inconnu/u,
    );
    expect(() => AppelDeService('paie.lecture')).not.toThrow();
  });

  it('ne lit le jeton que dans `Authorization: Bearer`', () => {
    const req = (authorization?: string) =>
      ({ headers: authorization === undefined ? {} : { authorization } }) as Request;
    expect(jetonPresente(req())).toBeNull();
    expect(jetonPresente(req('Basic hrp_svc_abc'))).toBeNull();
    expect(jetonPresente(req('Bearer'))).toBeNull();
    // Un jeton d'un autre format (une session, un JWT) n'est pas un jeton de service.
    expect(jetonPresente(req('Bearer eyJhbGciOi'))).toBeNull();
    expect(jetonPresente(req('  bearer   hrp_svc_abc '))).toBe('hrp_svc_abc');
  });
});

describe('HRP-134 — curseur du flux et domaines fermés', () => {
  it('relit le curseur qu’il a écrit', () => {
    const position = {
      at: new Date('2026-11-05T10:00:00.000Z'),
      id: '0193aaaa-0000-7000-8000-000000000001',
    };
    expect(lireCurseur(ecrireCurseur(position))).toEqual(position);
  });

  it.each([
    ['du texte illisible', 'pas-du-json'],
    ['un objet', Buffer.from('{"a":1}').toString('base64url')],
    ['trois éléments', Buffer.from('["2026-11-05T10:00:00.000Z","x","y"]').toString('base64url')],
    [
      'un identifiant qui n’en est pas un',
      Buffer.from('["2026-11-05T10:00:00.000Z","DROP"]').toString('base64url'),
    ],
    [
      'une date impossible',
      Buffer.from('["pas une date","0193aaaa-0000-7000-8000-000000000001"]').toString('base64url'),
    ],
    [
      'une date qui n’est pas une chaîne',
      Buffer.from('[12,"0193aaaa-0000-7000-8000-000000000001"]').toString('base64url'),
    ],
  ])('refuse %s, jamais remis à zéro', (_cas, curseur) => {
    expect(() => lireCurseur(curseur)).toThrow(ApiException);
    try {
      lireCurseur(curseur);
    } catch (erreur) {
      expect(JSON.stringify((erreur as ApiException).details)).toContain(
        REFUS_PAIE.CURSEUR_INVALIDE,
      );
    }
  });

  it('dit les domaines que l’offre ferme (HRP-021)', () => {
    expect(domainesFermes(['conges', 'primes'])).toEqual([]);
    expect(domainesFermes(['conges'])).toEqual(['PRIME']);
    expect(domainesFermes(['primes'])).toEqual(['CONGE']);
    expect(domainesFermes([])).toEqual(['CONGE', 'PRIME']);
  });

  it('nomme le fichier par sa période, et n’écrit qu’un en-tête sans éléments', () => {
    const vide = {
      periode: { du: '2026-11-01', au: '2026-11-30', bornes: 'INCLUSES' as const },
      genereLe: '2026-12-01T00:00:00.000Z',
      domainesFermes: [],
      elements: [],
    };
    expect(nomFichierPaie(vide, 'json')).toBe('elements-paie-2026-11-01-2026-11-30.json');
    expect(csvPaie(vide).trimEnd().split('\r\n')).toHaveLength(1);
  });
});

describe('HRP-134 — middleware du jeton de service', () => {
  const requete = (surcharge: Partial<Request> = {}): Request =>
    ({
      originalUrl: '/api/v1/service/paie/flux',
      method: 'GET',
      headers: { authorization: `Bearer ${genererJeton().valeur}` },
      ip: '10.0.0.1',
      socket: {},
      auth: { userId: 'compte' },
      ...surcharge,
    }) as unknown as Request;

  it('efface l’acteur du cookie et pose l’appelant du jeton (CA-5)', async () => {
    const authentifier = jest.fn().mockResolvedValue({ appelant: APPELANT });
    const middleware = new JetonServiceMiddleware({
      authentifier,
    } as unknown as JetonsServiceService);
    const req = requete();
    const next: NextFunction = jest.fn();
    await middleware.use(req, {} as Response, next);
    expect(req.auth).toBeUndefined();
    expect(req.service).toBe(APPELANT);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('laisse passer sans rien toucher une requête sans jeton', async () => {
    const authentifier = jest.fn();
    const middleware = new JetonServiceMiddleware({
      authentifier,
    } as unknown as JetonsServiceService);
    const req = requete({ headers: {} });
    const next: NextFunction = jest.fn();
    await middleware.use(req, {} as Response, next);
    expect(req.auth).toEqual({ userId: 'compte' });
    expect(authentifier).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it('borne les présentations d’une adresse : au-delà, la base n’est plus lue (HRP-101)', async () => {
    const authentifier = jest.fn().mockResolvedValue({ refus: { motif: 'INCONNU' } });
    const middleware = new JetonServiceMiddleware({
      authentifier,
    } as unknown as JetonsServiceService);
    const seuil = QUOTA_JETON_PAR_FENETRE * 5;
    for (let i = 0; i < seuil; i += 1) {
      await middleware.use(requete(), {} as Response, jest.fn());
    }
    expect(authentifier).toHaveBeenCalledTimes(seuil);

    const req = requete();
    await middleware.use(req, {} as Response, jest.fn());
    expect(req.serviceRefus).toEqual({ motif: 'TROP_D_ECHECS' });
    expect(authentifier).toHaveBeenCalledTimes(seuil);

    // Une autre adresse, lue par la socket faute d'`ip`, n'en pâtit pas.
    const ailleurs = requete({
      ip: undefined,
      socket: { remoteAddress: '10.0.0.2' } as Request['socket'],
    });
    await middleware.use(ailleurs, {} as Response, jest.fn());
    expect(ailleurs.serviceRefus).toEqual({ motif: 'INCONNU' });
    // Et sans adresse du tout, un seau « inconnue ».
    const anonyme = requete({ ip: undefined, socket: {} as Request['socket'] });
    await middleware.use(anonyme, {} as Response, jest.fn());
    expect(authentifier).toHaveBeenCalledTimes(seuil + 2);
  });

  it('une réussite remet le compteur de l’adresse à zéro', async () => {
    const seuil = QUOTA_JETON_PAR_FENETRE * 5;
    const authentifier = jest.fn().mockResolvedValue({ refus: { motif: 'INCONNU' } });
    const middleware = new JetonServiceMiddleware({
      authentifier,
    } as unknown as JetonsServiceService);
    for (let i = 0; i < seuil - 1; i += 1) {
      await middleware.use(requete(), {} as Response, jest.fn());
    }
    // La dernière présentation admise réussit : le compteur repart de zéro.
    authentifier.mockResolvedValueOnce({ appelant: APPELANT });
    const reussie = requete();
    await middleware.use(reussie, {} as Response, jest.fn());
    expect(reussie.service).toBe(APPELANT);

    for (let i = 0; i < seuil; i += 1) {
      await middleware.use(requete(), {} as Response, jest.fn());
    }
    expect(authentifier).toHaveBeenCalledTimes(2 * seuil);
  });

  it('CA-8 — répond 405 à une écriture sous l’espace de service, sans rien lire', async () => {
    const authentifier = jest.fn();
    const middleware = new JetonServiceMiddleware({
      authentifier,
    } as unknown as JetonsServiceService);
    const reponse = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next: NextFunction = jest.fn();
    await middleware.use(requete({ method: 'DELETE' }), reponse as unknown as Response, next);
    expect(reponse.setHeader).toHaveBeenCalledWith('Allow', 'GET, HEAD');
    expect(reponse.status).toHaveBeenCalledWith(405);
    expect(next).not.toHaveBeenCalled();
    expect(authentifier).not.toHaveBeenCalled();

    // Hors de l'espace de service, une écriture suit son chemin ordinaire.
    await middleware.use(
      requete({ method: 'POST', originalUrl: '/api/v1/paie/export', headers: {} }),
      reponse as unknown as Response,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('HRP-134 — intercepteur de l’API de service (CA-6, CA-9)', () => {
  const construire = (options: { notificationEchoue?: boolean } = {}) => {
    const consigner = jest.fn().mockResolvedValue(undefined);
    const noterUsage = jest.fn().mockResolvedValue(undefined);
    const detenteursEntreprise = jest.fn().mockResolvedValue(['admin-1']);
    const envoyer = options.notificationEchoue
      ? jest.fn().mockRejectedValue(new Error('file de courriel indisponible'))
      : jest.fn().mockResolvedValue(undefined);
    const intercepteur = new AppelServiceInterceptor(
      { consigner } as unknown as AuditService,
      { noterUsage } as unknown as JetonsServiceService,
      { detenteursEntreprise } as unknown as PopulationService,
      { envoyer } as unknown as NotificationService,
    );
    return { intercepteur, consigner, noterUsage, envoyer };
  };

  const contexte = (req: Partial<Request>): ExecutionContext =>
    ({
      switchToHttp: () => ({ getRequest: () => req }),
    }) as unknown as ExecutionContext;

  const appel = (resultat: CallHandler['handle']): CallHandler => ({ handle: resultat });

  it('ne touche pas à un appel sans jeton', async () => {
    const { intercepteur, consigner } = construire();
    const valeur = await lastValueFrom(
      intercepteur.intercept(
        contexte({ method: 'GET', path: '/x' }),
        appel(() => of('ok')),
      ),
    );
    expect(valeur).toBe('ok');
    expect(consigner).not.toHaveBeenCalled();
  });

  it('trace l’appel réussi avec son volume, ses seuls paramètres déclarés, puis note l’usage', async () => {
    const { intercepteur, consigner, noterUsage } = construire();
    const req = {
      method: 'GET',
      path: '/api/v1/service/paie/flux',
      query: { apres: 'curseur', limite: '10', nom: 'Arfaoui', du: ['tableau'] },
      service: APPELANT,
      volumeService: 7,
    } as unknown as Request;
    await lastValueFrom(
      intercepteur.intercept(
        contexte(req),
        appel(() => of({})),
      ),
    );
    expect(consigner).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: null,
        resourceId: 'jeton-1',
        after: {
          jeton: 'Paie',
          // Sans route résolue, le chemin de la requête.
          route: 'GET /api/v1/service/paie/flux',
          statut: 'OK',
          volume: 7,
          parametres: { apres: 'curseur', limite: '10' },
        },
      }),
    );
    expect(noterUsage).toHaveBeenCalledWith('jeton-1');
  });

  it('trace un échec inattendu sous INTERNAL_ERROR et le laisse remonter', async () => {
    const { intercepteur, consigner } = construire();
    const req = {
      method: 'GET',
      path: '/p',
      route: { path: '/api/v1/service/paie/flux' },
      query: {},
      service: { ...APPELANT, jetonId: 'jeton-echec' },
    } as unknown as Request;
    await expect(
      lastValueFrom(
        intercepteur.intercept(
          contexte(req),
          appel(() => throwError(() => new Error('panne'))),
        ),
      ),
    ).rejects.toThrow('panne');
    expect(consigner).toHaveBeenCalledWith(
      expect.objectContaining({
        after: expect.objectContaining({
          statut: ERROR_CODES.INTERNAL_ERROR,
          volume: 0,
          route: 'GET /api/v1/service/paie/flux',
        }) as object,
      }),
    );
  });

  it('au-delà du quota : 429, une alerte par fenêtre, et une alerte manquée ne lève pas la limite', async () => {
    const { intercepteur, consigner, envoyer } = construire({ notificationEchoue: true });
    const req = {
      method: 'GET',
      path: '/p',
      query: {},
      service: { ...APPELANT, jetonId: 'jeton-bavard' },
    } as unknown as Request;
    for (let i = 0; i < QUOTA_APPELS_SERVICE; i += 1) {
      await lastValueFrom(
        intercepteur.intercept(
          contexte(req),
          appel(() => of(i)),
        ),
      );
    }
    consigner.mockClear();

    const handle = jest.fn(() => of('jamais'));
    for (let i = 0; i < 2; i += 1) {
      await expect(
        lastValueFrom(intercepteur.intercept(contexte(req), appel(handle))),
      ).rejects.toMatchObject({ code: ERROR_CODES.RATE_LIMITED });
    }
    // Le handler n'est jamais exécuté au-delà du quota.
    expect(handle).not.toHaveBeenCalled();
    // Une seule entrée de dépassement, une seule tentative d'alerte.
    expect(consigner).toHaveBeenCalledTimes(1);
    expect(envoyer).toHaveBeenCalledTimes(1);
  });
});

describe('HRP-134 — contrôleurs, hors du pipeline', () => {
  /*
   * La garde garantit une session ou un jeton avant le contrôleur ; ces
   * replis disent ce qui se passerait sans elle : aucun acteur n'émet de
   * jeton, et une offre inconnue ferme tous les domaines plutôt que de les
   * ouvrir.
   */
  const contenuVide = (du: string, au: string) => ({
    periode: { du, au, bornes: 'INCLUSES' as const },
    genereLe: '2026-12-01T00:00:00.000Z',
    domainesFermes: domainesFermes([]),
    elements: [],
  });

  it('sans acteur, aucun jeton n’est émis ni révoqué', async () => {
    const emettre = jest.fn();
    const controleur = new JetonsServiceController({ emettre } as unknown as JetonsServiceService);
    await expect(
      controleur.emettre(
        { nom: 'x', perimetres: ['paie.lecture'], expireLe: '2027-01-01' },
        {} as Request,
        { setHeader: jest.fn() } as unknown as Response,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.UNAUTHENTICATED });
    await expect(
      controleur.revoquer('0193aaaa-0000-7000-8000-000000000001', {} as Request),
    ).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
    expect(emettre).not.toHaveBeenCalled();
  });

  it('sans offre connue, tous les domaines sont fermés', async () => {
    const periode = jest.fn((p: { du: string; au: string }) =>
      Promise.resolve(contenuVide(p.du, p.au)),
    );
    const apercu = jest.fn().mockResolvedValue({});
    const flux = jest
      .fn()
      .mockResolvedValue({ elements: [], curseur: null, complet: true, domainesFermes: [] });
    const elements = { periode, apercu, flux } as unknown as ElementsPaieService;

    await new PaieController(elements, {} as AuditService).apercu(
      { du: '2026-11-01', au: '2026-11-30' },
      {} as Request,
    );
    expect(apercu).toHaveBeenCalledWith({ du: '2026-11-01', au: '2026-11-30' }, []);

    const service = new ServicePaieController(elements);
    const req = {} as Request;
    await service.elementsDeLaPeriode(
      { du: '2026-11-01', au: '2026-11-30', format: 'json' },
      req,
      {} as Response,
    );
    expect(periode).toHaveBeenLastCalledWith({ du: '2026-11-01', au: '2026-11-30' }, []);
    expect(req.volumeService).toBe(0);
    await service.elementsDUnEmploye('E-001', { du: '2026-11-01', au: '2026-11-30' }, req);
    expect(periode).toHaveBeenLastCalledWith({ du: '2026-11-01', au: '2026-11-30' }, [], 'E-001');
    await service.flux({ limite: 10 }, req);
    expect(flux).toHaveBeenCalledWith(undefined, 10, []);
  });
});
