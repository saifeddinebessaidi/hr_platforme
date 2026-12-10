/**
 * Mon espace — l'identité vient de la session (HRP-068, `RG-SEC-02`).
 *
 * `CA-ESP-02` et `TST-003` disent la même chose de deux façons : changer un
 * identifiant dans l'URL ou dans le corps ne doit jamais rendre les données
 * d'un autre. La façon la plus sûre de le tenir n'est pas de vérifier que
 * l'identifiant fourni est bien le sien — ce serait déjà l'avoir accepté —,
 * c'est de **n'en accepter aucun**.
 *
 * Ce fichier porte le vocabulaire de cette règle, partagé entre l'API, qui
 * la fait respecter, et le web, qui sait alors ne pas l'envoyer.
 */

/**
 * Les clés qui désignent un employé dans une requête.
 *
 * Une **liste explicite** et non une expression régulière sur « id » : une
 * règle qui attrape tout attrape aussi `typeCongeId`, et un endpoint
 * légitime de Mon espace se serait trouvé fermé sans raison lisible. Les
 * variantes de casse et de langue y figurent parce qu'un client les
 * essaiera — c'est précisément ce que `TST-003` consiste à faire.
 */
export const CLES_IDENTIFIANT_EMPLOYE: readonly string[] = [
  'employeId',
  'employeeId',
  'employe_id',
  'employee_id',
  'employeID',
  'dossierId',
  'dossier_id',
];

/** Codes de refus de Mon espace, portés par `details[].rule`. */
export const REFUS_MOI = {
  /**
   * `CA-3` — un identifiant d'employé a été envoyé.
   *
   * Refusé et non ignoré : l'ignorer en silence aurait été plus doux et
   * moins sûr, puisque le client qui l'envoie croit qu'il sert.
   */
  IDENTIFIANT_REFUSE: 'moi-identifiant-refuse',
  /**
   * `CA-4` — le compte n'a pas de dossier employé.
   *
   * **403 et non 404** : Mon espace est l'espace de *mon dossier*, et un
   * compte qui n'en a pas ne regarde pas une donnée absente, il regarde une
   * porte qui ne lui est pas ouverte.
   */
  SANS_DOSSIER: 'moi-sans-dossier',
} as const;

export type CodeRefusMoi = (typeof REFUS_MOI)[keyof typeof REFUS_MOI];
