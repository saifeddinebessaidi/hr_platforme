'use client';

import { PERMISSIONS } from '@hrp/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useContexteUtilisateur, usePermissions } from '@/components/layout/contexte-utilisateur';

/**
 * `/primes/circuit` — l'adresse que portent les notifications du circuit
 * (HRP-122) : elle conduit à **la** file de l'appelant.
 *
 * Une notification part vers une population et non vers une porte nommée ;
 * c'est donc ici, sur les droits lus du contexte, qu'on choisit la page
 * (`HRP-031`). Qui détient les deux portes — un rôle personnalisé
 * (`HRP-098`) — choisit lui-même ; qui n'en détient aucune lit pourquoi,
 * une page vide se lisant comme une panne (`HRP-069`).
 */
export default function CircuitPrimesPage(): React.JSX.Element {
  const t = useTranslations('circuitPrime');
  const router = useRouter();
  const { contexte } = useContexteUtilisateur();
  const permissions = usePermissions();

  const valider = permissions.has(PERMISSIONS.PRIMES_PRIME_VALIDER);
  const approuver = permissions.has(PERMISSIONS.PRIMES_PRIME_APPROUVER);

  React.useEffect(() => {
    if (valider && !approuver) router.replace('/primes/circuit/validation');
    if (approuver && !valider) router.replace('/primes/circuit/approbation');
  }, [valider, approuver, router]);

  if (contexte === null) return <p role="status">{t('chargement')}</p>;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
      {valider && approuver ? (
        <ul className="list-disc space-y-1 pl-6">
          <li>
            <Link className="underline" href="/primes/circuit/validation">
              {t('titres.validation_rh')}
            </Link>
          </li>
          <li>
            <Link className="underline" href="/primes/circuit/approbation">
              {t('titres.approbation_finance')}
            </Link>
          </li>
        </ul>
      ) : !valider && !approuver ? (
        <p>{t('aucuneFile')}</p>
      ) : (
        <p role="status">{t('chargement')}</p>
      )}
    </div>
  );
}
