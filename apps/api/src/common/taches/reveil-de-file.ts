import { AsyncResource } from 'node:async_hooks';

/** Passe de rattrapage : redémarrage, écriture faite par un autre processus. */
export const INTERVALLE_RATTRAPAGE_MS = 60 * 60 * 1000;

/** Regroupe les signaux rapprochés : cent mises en file font une passe, pas cent. */
const REGROUPEMENT_MS = 1_000;

/**
 * Réveille une file quand elle a du travail, au lieu de l'interroger en boucle.
 *
 * Une interrogation toutes les quinze secondes empêche une base hébergée de
 * s'endormir (Neon s'arrête après cinq minutes sans requête) et consomme le
 * quota de calcul du mois sans que personne n'utilise le produit. L'écriture
 * **signale** donc la file, et une passe horaire rattrape ce qu'aucun signal
 * n'a annoncé.
 *
 * La passe s'exécute dans le contexte du **démarrage** et non dans celui de la
 * requête qui signale : une minuterie hérite sinon de sa portée tenant.
 */
export class ReveilDeFile {
  private executer: (() => void) | undefined;
  private rattrapage: NodeJS.Timeout | undefined;
  private readonly prevus = new Map<number, NodeJS.Timeout>();
  private enCours = false;
  private aRefaire = false;

  constructor(private readonly passe: () => Promise<void>) {}

  /** Sans `rattrapage`, la file ne passe que sur signal : ni au démarrage, ni chaque heure. */
  demarrer(options: { rattrapage: boolean }): void {
    this.executer = AsyncResource.bind(() => void this.passer());
    if (!options.rattrapage) return;

    this.rattrapage = setInterval(this.executer, INTERVALLE_RATTRAPAGE_MS);
    this.rattrapage.unref();
    // Ce qu'un arrêt a laissé en file ne doit pas attendre une heure.
    this.signaler();
  }

  /** Demande une passe dans `delaiMs`. Sans effet tant que la file n'est pas démarrée. */
  signaler(delaiMs = 0): void {
    const executer = this.executer;
    if (!executer) return;

    const creneau = Math.floor((Date.now() + delaiMs) / REGROUPEMENT_MS) + 1;
    if (this.prevus.has(creneau)) return;

    const minuterie = setTimeout(
      () => {
        this.prevus.delete(creneau);
        executer();
      },
      creneau * REGROUPEMENT_MS - Date.now(),
    );
    minuterie.unref();
    this.prevus.set(creneau, minuterie);
  }

  arreter(): void {
    this.executer = undefined;
    if (this.rattrapage) clearInterval(this.rattrapage);
    for (const minuterie of this.prevus.values()) clearTimeout(minuterie);
    this.prevus.clear();
  }

  private async passer(): Promise<void> {
    // Un signal reçu pendant une passe en redemande une : la ligne qu'il
    // annonce a pu être écrite après la lecture de la file.
    if (this.enCours) {
      this.aRefaire = true;
      return;
    }
    this.enCours = true;
    try {
      await this.passe();
    } finally {
      this.enCours = false;
      if (this.aRefaire) {
        this.aRefaire = false;
        this.signaler();
      }
    }
  }
}
