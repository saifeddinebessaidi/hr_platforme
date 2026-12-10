import { TEMPLATES, renderTemplate, type TemplateKey } from './index';
import { echapper } from './layout';

/**
 * Gabarits de courriel (HRP-029).
 *
 * Deux choses s'y vérifient : qu'un courriel ne porte **aucune donnée RH
 * sensible** (CA-3), et qu'une variable venue de la base ne peut pas injecter
 * de balisage dans le client de messagerie.
 */

const CLES = Object.keys(TEMPLATES) as TemplateKey[];

/** Rend chaque gabarit avec un jeu de variables plausible. */
function rendre(cle: TemplateKey): { subject: string; text: string; html: string } {
  switch (cle) {
    case 'invitation':
      return renderTemplate(cle, {
        prenom: 'Alice',
        entreprise: 'Medina Textile',
        lien: 'https://rh.exemple.tn/invitation/abc',
      });
    case 'reinitialisation-mot-de-passe':
      return renderTemplate(cle, {
        prenom: 'Alice',
        lien: 'https://rh.exemple.tn/reinitialisation/abc',
        minutes: 60,
      });
    case 'mot-de-passe-modifie':
      return renderTemplate(cle, { prenom: 'Alice', lien: 'https://rh.exemple.tn/connexion' });
    case 'compte-verrouille':
      return renderTemplate(cle, {
        prenom: 'Alice',
        minutes: 15,
        lien: 'https://rh.exemple.tn/mot-de-passe-oublie',
      });
    case 'double-authentification-modifiee':
      return renderTemplate(cle, {
        prenom: 'Alice',
        lien: 'https://rh.exemple.tn/securite/double-authentification',
      });
    case 'notification-evaluation':
      return renderTemplate(cle, {
        prenom: 'Alice',
        campagne: 'Revue annuelle 2026',
        lien: 'https://rh.exemple.tn/performance/42',
      });
    case 'notification-plateforme':
      return renderTemplate(cle, {
        prenom: 'Alice',
        sujet: 'Une demande de congé attend votre décision',
        phrase: 'Une demande de congé vous est adressée.',
        action: 'Traiter la demande',
        lien: 'https://rh.exemple.tn/conges/42',
      });
  }
}

describe('gabarits de courriel', () => {
  it.each(CLES)('« %s » produit un objet, un texte et un HTML non vides', (cle) => {
    const rendu = rendre(cle);
    expect(rendu.subject.trim().length).toBeGreaterThan(0);
    expect(rendu.text.trim().length).toBeGreaterThan(0);
    expect(rendu.html).toContain('<html');
  });

  /**
   * CA-3 — aucun courriel ne porte de donnée RH sensible.
   *
   * Le filet principal est le **type** des variables : le gabarit
   * d'évaluation n'accepte ni note, ni commentaire, ni montant, le
   * compilateur le refuse. Ce test est le second filet, sur le texte figé.
   */
  describe('CA-3 — aucune donnée RH sensible', () => {
    const INTERDITS = [
      /\bnote\b/i,
      /\bscore\b/i,
      /\bcommentaire/i,
      /\bsalaire/i,
      /\brémunération/i,
      /\bprime\b/i,
      /\bmontant/i,
      /\bmotif\b/i,
      /\bTND\b/,
    ];

    it.each(CLES)('« %s » ne contient aucun terme de donnée sensible', (cle) => {
      const rendu = rendre(cle);
      const corpus = `${rendu.subject}\n${rendu.text}`;
      for (const interdit of INTERDITS) {
        // Le nom du gabarit est dans le titre du test : l'échec le nomme déjà.
        expect(corpus).not.toMatch(interdit);
      }
    });

    it('la notification d’évaluation renvoie vers la plateforme sans rien divulguer', () => {
      const rendu = rendre('notification-evaluation');
      expect(rendu.text).toContain('connectez-vous');
      expect(rendu.text).toContain('https://rh.exemple.tn/performance/42');
      // Aucun chiffre isolé : une note se serait glissée là.
      expect(rendu.text).not.toMatch(/\b\d{1,2}\s*\/\s*\d{1,2}\b/);
    });

    it.each(CLES)('« %s » rappelle que le contenu se lit sur la plateforme', (cle) => {
      expect(rendre(cle).text).toContain('aucune information confidentielle');
    });
  });

  describe('échappement', () => {
    it('neutralise le balisage dans une variable', () => {
      const rendu = renderTemplate('invitation', {
        prenom: '<script>alert(1)</script>',
        entreprise: 'Medina & Fils',
        lien: 'https://rh.exemple.tn/invitation/abc',
      });

      expect(rendu.html).not.toContain('<script>');
      expect(rendu.html).toContain('&lt;script&gt;');
      expect(rendu.html).toContain('Medina &amp; Fils');
    });

    it('échappe les caractères qui casseraient un attribut', () => {
      expect(echapper(`a"b'c<d>e&f`)).toBe('a&quot;b&#39;c&lt;d&gt;e&amp;f');
    });

    /** La version texte n'est pas du HTML : l'échapper la rendrait illisible. */
    it('laisse la version texte intacte', () => {
      const rendu = renderTemplate('invitation', {
        prenom: 'Alice & Bob',
        entreprise: 'Medina Textile',
        lien: 'https://rh.exemple.tn/invitation/abc',
      });
      expect(rendu.text).toContain('Alice & Bob');
    });
  });

  it('expose une clé stable, identique à celle du catalogue', () => {
    for (const cle of CLES) {
      expect(TEMPLATES[cle].key).toBe(cle);
    }
  });
});
