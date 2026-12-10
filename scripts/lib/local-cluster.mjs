import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Instance PostgreSQL locale appartenant au compte courant (HRP-002).
 *
 * Le cluster vit dans le répertoire personnel, sur un port dédié. Il n'a besoin
 * d'aucun droit d'administration : ni `sudo`, ni Docker, ni compte en ligne —
 * ce qu'exige `CA-7`. Il cohabite sans conflit avec une instance système
 * éventuelle, qui reste sur son propre port.
 */
export const CLUSTER_DIR = join(homedir(), '.local', 'share', 'hrp-pg');
export const DATA_DIR = join(CLUSTER_DIR, 'data');
export const LOG_FILE = join(CLUSTER_DIR, 'postgres.log');

/** Répertoire de la socket Unix : il sert aussi d'hôte aux connexions d'administration. */
export const SOCKET_DIR = CLUSTER_DIR;

export const PG_BIN = process.env.PG_BIN ?? '/usr/lib/postgresql/16/bin';

export function binary(name) {
  const candidate = join(PG_BIN, name);
  return existsSync(candidate) ? candidate : name;
}

export function clusterExists() {
  return existsSync(join(DATA_DIR, 'PG_VERSION'));
}

/**
 * Arguments de connexion en superutilisateur.
 *
 * Sur le cluster local, on passe par la socket Unix : l'authentification se
 * fait par compte système (*peer*), donc sans mot de passe à stocker nulle
 * part. À défaut de cluster local, on retombe sur la socket par défaut — le
 * cas d'une instance système où le rôle a été créé à la main.
 */
export function adminConnection(port) {
  return clusterExists()
    ? ['--host', SOCKET_DIR, '--port', String(port)]
    : ['--port', String(port)];
}
