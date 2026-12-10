/**
 * Compteur à fenêtre fixe (HRP-013, HRP-014).
 *
 * Partagé par la connexion et par la demande de réinitialisation. Les deux
 * comptent la même chose — des tentatives par clé sur une durée — mais en
 * tirent des conséquences opposées : la connexion refuse en 429, la
 * réinitialisation ignore silencieusement. La décision appartient donc à
 * l'appelant, jamais au compteur.
 *
 * **Portée : la mémoire du processus.** Correct tant que l'API tourne en un
 * exemplaire, faux dès qu'elle se duplique — N instances multiplieraient le
 * quota par N. À remplacer par un compteur partagé à la bascule (`HRP-138`).
 */

interface Fenetre {
  tentatives: number;
  /** Fin de la fenêtre. Passée cette date, le compteur repart à zéro. */
  expireA: number;
}

/** Au-delà, les entrées périmées sont purgées pour borner la mémoire. */
const SEUIL_DE_PURGE = 10_000;

export class FixedWindowCounter {
  private readonly fenetres = new Map<string, Fenetre>();

  constructor(private readonly fenetreMs: number) {}

  /**
   * Enregistre une tentative.
   * @returns le nombre de tentatives sur la fenêtre courante, celle-ci comprise.
   */
  hit(cle: string, now: number = Date.now()): number {
    this.purger(now);

    const fenetre = this.fenetres.get(cle);
    if (!fenetre || fenetre.expireA <= now) {
      this.fenetres.set(cle, { tentatives: 1, expireA: now + this.fenetreMs });
      return 1;
    }

    fenetre.tentatives += 1;
    return fenetre.tentatives;
  }

  /** Oublie une clé — après un succès, par exemple. */
  reset(cle: string): void {
    this.fenetres.delete(cle);
  }

  /** Vide tous les compteurs. Sert aux tests et au déblocage administratif. */
  clearAll(): void {
    this.fenetres.clear();
  }

  private purger(now: number): void {
    if (this.fenetres.size < SEUIL_DE_PURGE) return;
    for (const [cle, fenetre] of this.fenetres) {
      if (fenetre.expireA <= now) this.fenetres.delete(cle);
    }
  }
}
