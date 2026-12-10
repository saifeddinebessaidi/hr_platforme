import { PERMISSIONS, SCOPES, type Permission, type Scope } from '@hrp/shared';
import {
  conditionPourPortee,
  whereDePortee,
  type ScopeCondition,
  type ScopeMapping,
} from './scope-condition';

/**
 * Traduction de chaque portée en condition de requête (HRP-017).
 *
 * Éprouvée comme une fonction pure, portée par portée : c'est la règle qui
 * décide **quelles lignes** un utilisateur voit, et elle doit pouvoir se lire
 * cas par cas sans monter une base.
 */
describe('Traduction d’une portée en condition de requête', () => {
  const MOI = '01930000-0000-7000-8000-000000000001';
  const COLLEGUE = '01930000-0000-7000-8000-000000000002';
  const DEPARTEMENT = '01930000-0000-7000-8000-00000000d001';

  /** Une demande de congé : elle désigne un employé, pas un département. */
  const demande: ScopeMapping = { employeField: 'employeId' };

  /** L'employé lui-même : la portée se pose sur sa clé primaire. */
  const employe: ScopeMapping = {
    employeField: 'id',
    departementField: 'departementId',
    siteField: 'siteId',
  };

  /** Permission RH quelconque : le cas courant, hors console opérateur. */
  const PERMISSION_RH: Permission = PERMISSIONS.CONGES_DEMANDE_CONSULTER;
  /** Permission d'exploitation du SaaS (HRP-019). */
  const PERMISSION_PLATEFORME: Permission = PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE;

  const condition = (portee: Scope, refs: readonly string[] = [], ids: readonly string[] = []) =>
    conditionPourPortee(PERMISSION_RH, portee, refs, async () => ids);

  describe('portées qui désignent des employés', () => {
    it.each([
      [SCOPES.PROPRE, [MOI]],
      [SCOPES.EQUIPE_DIRECTE, [COLLEGUE]],
      [SCOPES.SOUS_ARBRE, [COLLEGUE, MOI]],
    ])('« %s » filtre sur le périmètre résolu', async (portee, ids) => {
      const where = await whereDePortee(condition(portee, [], ids), demande);
      expect(where).toEqual({ employeId: { in: ids } });
    });

    it('se pose sur la clé primaire quand le modèle est l’employé', async () => {
      const where = await whereDePortee(condition(SCOPES.PROPRE, [], [MOI]), employe);
      expect(where).toEqual({ id: { in: [MOI] } });
    });

    /**
     * Un périmètre vide n'est pas « aucun filtre » : c'est « aucune ligne ».
     * L'inverse serait la faille exacte que cette garde doit fermer.
     */
    it('refuse tout quand le périmètre est vide', async () => {
      const where = await whereDePortee(condition(SCOPES.EQUIPE_DIRECTE, [], []), demande);
      expect(where).toEqual({ employeId: { in: [] } });
    });
  });

  describe('portées qui désignent une entité', () => {
    it('filtre sur la colonne du modèle quand elle existe', async () => {
      const where = await whereDePortee(condition(SCOPES.DEPARTEMENT, [DEPARTEMENT]), employe);
      expect(where).toEqual({ departementId: { in: [DEPARTEMENT] } });
    });

    it('filtre sur le site quand le modèle le porte', async () => {
      const where = await whereDePortee(condition(SCOPES.SITE, [DEPARTEMENT]), employe);
      expect(where).toEqual({ siteId: { in: [DEPARTEMENT] } });
    });

    /**
     * Une demande de congé ne porte pas de département : la portée retombe
     * sur les employés qui y sont rattachés. Sans cela, un chargé RH de
     * portée départementale verrait toutes les demandes de l'entreprise.
     */
    it('retombe sur les employés du département quand le modèle ne le porte pas', async () => {
      const where = await whereDePortee(
        condition(SCOPES.DEPARTEMENT, [DEPARTEMENT], [COLLEGUE]),
        demande,
      );
      expect(where).toEqual({ employeId: { in: [COLLEGUE] } });
    });
  });

  describe('portées sans condition de lignes', () => {
    it('n’ajoute rien en portée entreprise — le filtre de tenant suffit', async () => {
      const portee = condition(SCOPES.ENTREPRISE);
      expect(portee).toEqual({ kind: 'tous' });
      expect(await whereDePortee(portee, demande)).toBeNull();
    });

    it('refuse la portée plateforme à une permission RH (HRP-022)', async () => {
      const portee = condition(SCOPES.PLATEFORME);
      expect(portee).toEqual({ kind: 'aucun' });
      expect(await whereDePortee(portee, demande)).toEqual({ id: { in: [] } });
    });
  });

  /**
   * Le point que `HRP-019` ajoute : la portée `PLATEFORME` n'est pas « la plus
   * large de toutes », c'est une autre population de tables. Elle ouvre les
   * permissions d'exploitation et seulement elles.
   */
  describe('permissions d’exploitation (HRP-019)', () => {
    const plateforme = (portee: Scope) =>
      conditionPourPortee(PERMISSION_PLATEFORME, portee, [], async () => []);

    it('n’ajoute aucune condition de lignes en portée plateforme', async () => {
      const portee = plateforme(SCOPES.PLATEFORME);
      expect(portee).toEqual({ kind: 'tous' });
      expect(await whereDePortee(portee, demande)).toBeNull();
    });

    it.each([SCOPES.ENTREPRISE, SCOPES.DEPARTEMENT, SCOPES.PROPRE])(
      'n’ouvre rien en portée « %s » — la combinaison n’a pas de sens',
      async (portee) => {
        expect(plateforme(portee)).toEqual({ kind: 'aucun' });
      },
    );
  });

  /**
   * Le périmètre est une promesse, et c'est volontaire : la plupart des
   * requêtes d'un appel HTTP ne touchent aucun modèle porté. Dérouler un
   * sous-arbre hiérarchique pour rien coûterait une requête récursive par
   * appel.
   */
  it('ne résout le périmètre que si le modèle en a besoin', async () => {
    const resoudre = jest.fn(async () => [MOI]);
    const porteeEntreprise = conditionPourPortee(PERMISSION_RH, SCOPES.ENTREPRISE, [], resoudre);

    await whereDePortee(porteeEntreprise, demande);
    expect(resoudre).not.toHaveBeenCalled();

    await whereDePortee(conditionPourPortee(PERMISSION_RH, SCOPES.PROPRE, [], resoudre), demande);
    expect(resoudre).toHaveBeenCalledTimes(1);
  });

  it('couvre toutes les portées du catalogue', () => {
    const portees = Object.values(SCOPES);
    const traduites = portees.map((portee) => condition(portee).kind);

    expect(traduites).not.toContain(undefined);
    expect(new Set(traduites)).toEqual(
      new Set<ScopeCondition['kind']>(['tous', 'aucun', 'restreint']),
    );
  });
});
