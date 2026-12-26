import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../auth/permissions';
import { CLES_COORDONNEES, type EmployeFiche } from './employe.schema';
import { ONGLETS_FICHE, ongletsVisibles, projeterFiche } from './fiche.schema';

/**
 * Onglets et projection de la fiche employé (HRP-040).
 *
 * Deux règles pures, éprouvées sans base ni requête : ce que l'utilisateur
 * voit, et ce que la réponse contient. La seconde est une règle de sécurité —
 * un champ retiré de l'affichage mais présent dans le corps est un champ
 * divulgué.
 */

const FICHE: EmployeFiche = {
  id: 'e-1',
  matricule: 'E-001',
  prenom: 'Amina',
  nom: 'Ben Salah',
  emailPro: 'amina@a.tn',
  poste: 'Développeuse',
  departementId: 'd-1',
  equipeId: null,
  roleId: null,
  siteId: 's-1',
  gradeId: null,
  managerId: null,
  userId: null,
  statut: 'ACTIVE',
  dateEmbauche: '2026-03-01',
  dateSortie: null,
  reembaucheDeId: null,
  champsPersonnalises: {},
  coordonneesLisibles: true,
  regimeHeures: 40,
  rythmeTravail: [2, 2, 2, 2, 2, 0, 0],
  telephone: '+216 20 000 000',
  telephonePersonnel: '+216 20 111 111',
  emailPersonnel: 'amina@perso.tn',
  adresse: '12 rue des Oliviers',
  codePostal: '1000',
  ville: 'Tunis',
  pays: 'TN',
  contactUrgenceNom: 'Sami',
  contactUrgenceLien: 'Frère',
  contactUrgenceTelephone: '+216 20 222 222',
};

describe('onglets de la fiche (CA-2)', () => {
  it('ouvre le premier onglet à quiconque peut lire la fiche', () => {
    expect(ongletsVisibles([]).map((onglet) => onglet.id)).toEqual(['informations']);
  });

  it('ajoute l’équipe au lecteur de fiches', () => {
    // L'onglet montre des fiches : c'est le droit de les lire qui l'ouvre, et
    // non celui de l'organigramme — que le rôle Employé implicite accorde à
    // tout le monde, ce qui en ferait un onglet affiché pour chacun et vide
    // pour presque tous.
    const visibles = ongletsVisibles([PERMISSIONS.EMPLOYES_FICHE_CONSULTER]);

    expect(visibles.map((onglet) => onglet.id)).toEqual(['informations', 'equipe']);
  });

  it('n’annonce aucun onglet dont le contenu n’est pas livré', () => {
    // Un onglet déclaré mais vide se clique et ne montre rien, ce qui se lit
    // comme une panne. Détenir toutes les permissions ne doit pas en ouvrir un.
    const toutes = ONGLETS_FICHE.map((onglet) => onglet.permission ?? 'x');
    const visibles = ongletsVisibles(toutes);

    expect(visibles.every((onglet) => onglet.livre)).toBe(true);
  });

  it('nomme le ticket de chaque onglet encore à livrer', () => {
    // Sans cela, un onglet resterait à `false` sans que personne sache qui
    // devait le livrer.
    for (const onglet of ONGLETS_FICHE) {
      expect(onglet.ticket, onglet.id).toMatch(/^HRP-\d{3}$/);
    }
  });
});

describe('projection de la fiche (CA-3)', () => {
  it('rend les coordonnées au porteur du droit', () => {
    const projetee = projeterFiche(FICHE, { coordonnees: true });

    expect(projetee.coordonneesLisibles).toBe(true);
    expect(projetee.telephonePersonnel).toBe('+216 20 111 111');
  });

  it('retire les clés plutôt que de les vider', () => {
    const projetee = projeterFiche(FICHE, { coordonnees: false }) as unknown as Record<
      string,
      unknown
    >;

    // **Retirées, pas à `null`** : un formulaire qui recevrait `null` le
    // renverrait tel quel et effacerait un numéro jamais affiché.
    for (const cle of CLES_COORDONNEES) {
      expect(Object.keys(projetee), cle).not.toContain(cle);
    }
    expect(projetee['coordonneesLisibles']).toBe(false);
  });

  it('laisse intact ce qui relève de l’organisation', () => {
    const projetee = projeterFiche(FICHE, { coordonnees: false });

    // Qui occupe quel poste, sous quel manager : un manager en a besoin tous
    // les jours, et ce n'est pas une donnée privée.
    expect(projetee).toMatchObject({
      poste: 'Développeuse',
      departementId: 'd-1',
      emailPro: 'amina@a.tn',
    });
  });

  it('ne modifie pas la fiche d’origine', () => {
    projeterFiche(FICHE, { coordonnees: false });

    expect(FICHE.ville).toBe('Tunis');
  });
});
