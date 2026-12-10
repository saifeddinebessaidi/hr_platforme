/**
 * Prénom d'appel d'un destinataire de courriel, **provisoire** (HRP-014).
 *
 * Le compte n'est pas encore relié à un employé (`HRP-038`) : il n'existe
 * aucun prénom en base. La partie locale de l'adresse en tient lieu — elle
 * n'apprend rien au destinataire, qui possède cette adresse. À remplacer dès
 * que la relation existe.
 *
 * Isolé dans son propre fichier parce que trois services l'emploient
 * (réinitialisation, verrouillage, double authentification) : le laisser dans
 * l'un d'eux créait un cycle d'imports, que Nest traduit par une dépendance
 * `undefined` à l'injection — panne au démarrage, loin de sa cause.
 */
export function prenomProvisoire(email: string): string {
  const local = email.split('@')[0] ?? '';
  const mot = local.split(/[._-]/)[0] ?? local;
  if (!mot) return 'bonjour';
  return mot.charAt(0).toUpperCase() + mot.slice(1);
}
