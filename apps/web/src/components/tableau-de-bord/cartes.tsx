'use client';

import {
  PERMISSIONS,
  STATUTS_A_RENDRE,
  type DemandeEnAttente,
  type FileEvaluations,
  type FilePrimes,
  type Permission,
} from '@hrp/shared';
import { ArrowRight, Bell, CalendarCheck, ClipboardList, Coins } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { useListe, useRessource } from '@/components/common/ressources';

/**
 * Cartes du tableau de bord `PLT-DSH-001` (HRP-031).
 *
 * Le tableau de bord est un **cadre**, pas un écran : les modules y déposent
 * leurs cartes — congés à valider (`HRP-062`), évaluations à rendre
 * (`HRP-081`), primes à valider et à approuver (`HRP-124`), notifications.
 * Les raccourcis ont été retirés — ils doublaient le menu.
 *
 * **Une carte compte, elle ne liste pas** : elle lit l'endpoint de l'écran
 * qu'elle annonce — la même file, le même filtre — et y conduit. Une liste
 * recopiée ici serait une seconde file à tenir d'accord avec la première,
 * et un compteur calculé à part finirait par ne pas dire le même chiffre.
 * Une carte en échec le **dit** et n'emporte pas les autres (`HRP-069`).
 *
 * Chaque carte déclare la permission qui l'ouvre, exactement comme une entrée
 * de menu. Une carte de congés n'a aucune raison de paraître à qui ne peut pas
 * voir de congés — et, là encore, le serveur refuserait de toute façon les
 * données qu'elle irait chercher (`HRP-017`).
 */

export interface CarteTableauDeBord {
  id: string;
  /** Permission qui ouvre la carte. `null` = visible de tous. */
  permissionRequise: Permission | null;
  Rendu: React.ComponentType;
}

/**
 * Registre des cartes.
 *
 * Un tableau et non un `Map` mutable : l'ordre d'affichage est une décision,
 * et un registre qu'on remplit à l'import dépendrait de l'ordre des imports —
 * c'est-à-dire de rien.
 */
export const CARTES: readonly CarteTableauDeBord[] = [
  // Ce qui attend une décision d'abord : un tableau de bord sert à agir.
  {
    id: 'conges-a-valider',
    permissionRequise: PERMISSIONS.CONGES_DEMANDE_VALIDER,
    Rendu: CarteCongesAValider,
  },
  {
    id: 'evaluations-a-rendre',
    permissionRequise: PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR,
    Rendu: CarteEvaluationsARendre,
  },
  {
    id: 'primes-a-valider',
    permissionRequise: PERMISSIONS.PRIMES_PRIME_VALIDER,
    Rendu: CartePrimesAValider,
  },
  {
    id: 'primes-a-approuver',
    permissionRequise: PERMISSIONS.PRIMES_PRIME_APPROUVER,
    Rendu: CartePrimesAApprouver,
  },
  { id: 'notifications', permissionRequise: null, Rendu: CarteNotifications },
];

/** Cartes visibles pour un jeu de permissions. */
export function cartesPour(
  permissions: ReadonlySet<string>,
  registre: readonly CarteTableauDeBord[] = CARTES,
): readonly CarteTableauDeBord[] {
  return registre.filter(
    (carte) => carte.permissionRequise === null || permissions.has(carte.permissionRequise),
  );
}

/** Enveloppe commune : un titre, un corps. Les cartes ne dessinent pas leur cadre. */
export function Carte({
  titre,
  children,
}: {
  titre: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="bg-card shadow-card border-border-soft space-y-3 rounded-xl border p-5">
      <h2 className="text-base font-semibold">{titre}</h2>
      {children}
    </section>
  );
}

/**
 * Notifications non lues.
 *
 * Elle ne liste rien : l'écran `PLT-NOT-001` le fait déjà (`HRP-030`). Une
 * carte de tableau de bord dit **combien** et mène à l'écran ; la recopier
 * ici ferait deux listes à tenir d'accord.
 */
function CarteNotifications(): React.JSX.Element {
  const t = useTranslations('tableauDeBord.cartes.notifications');

  return (
    <Carte titre={t('titre')}>
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <Bell aria-hidden="true" className="size-4 shrink-0" />
        {t('description')}
      </p>
      <Link
        href="/notifications"
        className="text-primary inline-flex items-center gap-1 text-sm font-medium hover:underline"
      >
        {t('lien')}
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </Link>
    </Carte>
  );
}

/** Corps commun d'une carte de travail : un compteur, une précision, un lien. */
function CarteDeTravail({
  titre,
  icone: Icone,
  chargement,
  erreur,
  principal,
  detail,
  href,
  lien,
}: {
  titre: string;
  icone: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
  chargement: boolean;
  erreur: boolean;
  principal: string;
  detail: string | null;
  href: string;
  lien: string;
}): React.JSX.Element {
  const t = useTranslations('tableauDeBord.cartes');

  return (
    <Carte titre={titre}>
      {chargement ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('chargement')}
        </p>
      ) : erreur ? (
        <p role="alert" className="text-muted-foreground text-sm">
          {t('erreur')}
        </p>
      ) : (
        <div className="space-y-1">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Icone aria-hidden="true" className="size-4 shrink-0" />
            {principal}
          </p>
          {detail ? <p className="text-muted-foreground text-sm">{detail}</p> : null}
        </div>
      )}
      <Link
        href={href}
        className="text-primary inline-flex items-center gap-1 text-sm font-medium hover:underline"
      >
        {lien}
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </Link>
    </Carte>
  );
}

/**
 * Demandes de congé qui attendent ma décision — la file de `LEA-DSH-001`
 * (`HRP-065`), retard compris : il est **dérivé au serveur** et dit par un
 * mot, jamais recalculé ici.
 */
function CarteCongesAValider(): React.JSX.Element {
  const t = useTranslations('tableauDeBord.cartes.congesAValider');
  const file = useListe<DemandeEnAttente>('/conges/demandes/a-valider', 0);
  const enRetard = file.items.filter((demande) => demande.retard !== 'AUCUN').length;

  return (
    <CarteDeTravail
      titre={t('titre')}
      icone={CalendarCheck}
      chargement={file.chargement}
      erreur={file.erreur !== undefined}
      principal={t('nombre', { nombre: file.items.length })}
      detail={enRetard > 0 ? t('enRetard', { nombre: enRetard }) : null}
      href="/conges/equipe"
      lien={t('lien')}
    />
  );
}

/**
 * Évaluations que je dois encore rendre — la file de `PERF-REV-001`
 * (`HRP-081`), sur la campagne qu'elle affiche par défaut. « À rendre » est
 * la liste déclarée `STATUTS_A_RENDRE` : soumise n'est jamais en retard.
 */
function CarteEvaluationsARendre(): React.JSX.Element {
  const t = useTranslations('tableauDeBord.cartes.evaluationsARendre');
  const file = useRessource<FileEvaluations>('/performance/evaluations', 0);
  const lignes = file.valeur?.evaluations ?? [];
  const aRendre = lignes.filter((ligne) => STATUTS_A_RENDRE.includes(ligne.statut));
  const enRetard = aRendre.filter((ligne) => ligne.enRetard).length;
  const campagne = file.valeur?.campagne ?? null;

  return (
    <CarteDeTravail
      titre={t('titre')}
      icone={ClipboardList}
      chargement={file.chargement}
      erreur={file.erreur !== undefined}
      principal={campagne === null ? t('aucuneCampagne') : t('nombre', { nombre: aRendre.length })}
      detail={
        campagne === null
          ? null
          : enRetard > 0
            ? t('enRetard', { nombre: enRetard, campagne: campagne.nom })
            : t('campagne', { campagne: campagne.nom })
      }
      href="/performance/evaluations"
      lien={t('lien')}
    />
  );
}

function CartePrimes({
  porte,
  chemin,
  href,
}: {
  porte: 'validation' | 'approbation';
  chemin: string;
  href: string;
}): React.JSX.Element {
  const t = useTranslations(`tableauDeBord.cartes.primes.${porte}`);
  const file = useRessource<FilePrimes>(chemin, 0);
  const lots = file.valeur?.lots ?? [];
  const lignes = lots.reduce((total, lot) => total + lot.lignes.length, 0);

  return (
    <CarteDeTravail
      titre={t('titre')}
      icone={Coins}
      chargement={file.chargement}
      erreur={file.erreur !== undefined}
      principal={t('nombre', { nombre: lignes })}
      detail={lots.length > 0 ? t('lots', { nombre: lots.length }) : null}
      href={href}
      lien={t('lien')}
    />
  );
}

/** Primes qui attendent la validation RH — la file de `REW-APP-001` (`HRP-124`). */
function CartePrimesAValider(): React.JSX.Element {
  return (
    <CartePrimes
      porte="validation"
      chemin="/primes/circuit/file/validation"
      href="/primes/circuit/validation"
    />
  );
}

/** Primes qui attendent l'approbation Finance — la file de `REW-APP-001` (`HRP-124`). */
function CartePrimesAApprouver(): React.JSX.Element {
  return (
    <CartePrimes
      porte="approbation"
      chemin="/primes/circuit/file/approbation"
      href="/primes/circuit/approbation"
    />
  );
}
