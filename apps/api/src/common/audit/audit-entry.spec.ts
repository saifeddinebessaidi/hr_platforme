import { PERMISSIONS, SCOPES, type EffectiveRights } from '@hrp/shared';
import {
  AuditImmutableError,
  createAuditImmutabilityHook,
  OPERATIONS_INTERDITES,
} from '../../prisma/audit-immutability';
import {
  AUDIT_ACTIONS,
  VALEUR_MASQUEE,
  construireLigne,
  masquerEntree,
  peutLireChampSensible,
} from './audit-entry';

/**
 * Contenu d'une entrée et masquage des champs sensibles (HRP-026, CA-1 et CA-3).
 *
 * Sans base : ces deux règles décident ce qu'un journal *prouve*, elles
 * méritent d'être éprouvées cas par cas plutôt qu'au travers d'une requête.
 */

const droitsAvecSalaire = (): EffectiveRights =>
  new Map([[PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER, { scope: SCOPES.ENTREPRISE, scopeRefs: [] }]]);

const droitsSansSalaire = (): EffectiveRights =>
  new Map([[PERMISSIONS.EMPLOYES_FICHE_CONSULTER, { scope: SCOPES.ENTREPRISE, scopeRefs: [] }]]);

describe("construction d'une entrée (CA-1)", () => {
  const minimal = { resourceType: 'employe', resourceId: 'e-1', action: AUDIT_ACTIONS.MODIFIER };

  it('reprend tenant, acteur, rôles et trace du contexte', () => {
    const ligne = construireLigne(minimal, {
      tenantId: 't-1',
      actorUserId: 'u-1',
      actorRoles: ['hr_manager'],
      traceId: 'tr-1',
    });

    expect(ligne).toMatchObject({
      tenantId: 't-1',
      actorUserId: 'u-1',
      actorRoles: ['hr_manager'],
      resourceType: 'employe',
      resourceId: 'e-1',
      action: 'modifier',
      traceId: 'tr-1',
    });
  });

  it('laisse l’appelant nommer un tenant et un acteur que le contexte ignore', () => {
    const ligne = construireLigne(
      { ...minimal, tenantId: null, actorUserId: null },
      { tenantId: 't-1', actorUserId: 'u-1' },
    );

    expect(ligne.tenantId).toBeNull();
    expect(ligne.actorUserId).toBeNull();
  });

  it('ne consigne pas « hors-requete » comme identifiant de corrélation', () => {
    expect(construireLigne(minimal, { traceId: 'hors-requete' }).traceId).toBeNull();
  });

  it('omet avant et après plutôt que de les écrire nuls', () => {
    const creation = construireLigne({ ...minimal, after: { poste: 'Développeuse' } });

    expect('before' in creation).toBe(false);
    expect(creation.after).toEqual({ poste: 'Développeuse' });
  });

  it('copie les rôles et les champs sensibles au lieu de les référencer', () => {
    const roles = ['manager'];
    const ligne = construireLigne({ ...minimal, actorRoles: roles, sensitiveFields: ['salaire'] });

    roles.push('tenant_admin');

    expect(ligne.actorRoles).toEqual(['manager']);
    expect(ligne.sensitiveFields).toEqual(['salaire']);
  });
});

describe('masquage des champs sensibles (CA-3)', () => {
  const entree = {
    before: { poste: 'Développeuse', salaire: 2400 },
    after: { poste: 'Développeuse senior', salaire: 2900 },
    sensitiveFields: ['salaire'],
  };

  it('masque la valeur mais garde la clé : le changement reste visible', () => {
    const vue = masquerEntree(entree, droitsSansSalaire());

    expect(vue.before).toEqual({ poste: 'Développeuse', salaire: VALEUR_MASQUEE });
    expect(vue.after).toEqual({ poste: 'Développeuse senior', salaire: VALEUR_MASQUEE });
  });

  it('rend la valeur au rôle qui a le droit de voir le champ', () => {
    const vue = masquerEntree(entree, droitsAvecSalaire());

    expect(vue.before).toEqual({ poste: 'Développeuse', salaire: 2400 });
    expect(vue.after).toEqual({ poste: 'Développeuse senior', salaire: 2900 });
  });

  it('masque tout en l’absence de droits — le refus est le défaut', () => {
    expect(masquerEntree(entree, undefined).after).toEqual({
      poste: 'Développeuse senior',
      salaire: VALEUR_MASQUEE,
    });
  });

  it('masque un champ marqué sensible dont la permission n’est pas déclarée', () => {
    const inconnu = {
      before: null,
      after: { codeSecret: 'XYZ' },
      sensitiveFields: ['codeSecret'],
    };

    expect(masquerEntree(inconnu, droitsAvecSalaire()).after).toEqual({
      codeSecret: VALEUR_MASQUEE,
    });
    expect(peutLireChampSensible('codeSecret', droitsAvecSalaire())).toBe(false);
  });

  it('ne touche pas à l’entrée d’origine', () => {
    masquerEntree(entree, undefined);

    expect(entree.after.salaire).toBe(2900);
  });
});

describe('immuabilité au niveau du client Prisma (CA-2)', () => {
  const hook = createAuditImmutabilityHook();
  const query = jest.fn().mockResolvedValue('resultat');

  beforeEach(() => query.mockClear());

  it.each([...OPERATIONS_INTERDITES])('refuse « %s »', async (operation) => {
    await expect(hook({ operation, args: {}, query })).rejects.toBeInstanceOf(AuditImmutableError);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['create', 'createMany', 'findMany', 'count'])('laisse passer « %s »', async (op) => {
    await expect(hook({ operation: op, args: {}, query })).resolves.toBe('resultat');
    expect(query).toHaveBeenCalled();
  });
});
