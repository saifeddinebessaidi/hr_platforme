/**
 * Convention d'URL de l'API (HRP-007).
 *
 * `/api/v1/<ressource>`, noms de ressources au pluriel. La version est dans le
 * chemin : une rupture de contrat donnera `/api/v2`, les deux cohabitant le
 * temps de la migration des clients.
 */
export const API_VERSION = 'v1';
export const API_PREFIX = `api/${API_VERSION}`;
