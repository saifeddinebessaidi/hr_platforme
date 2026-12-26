'use client';

import { PERMISSIONS, type DemandeFiche, type SoldeConge } from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDate } from '@/lib/format';
import { enJours, enQuantite, useListe } from './commun';

/**
 * Onglet « Congés » de la fiche employé (`EMP-PRO-001`, `HRP-040`).
 *
 * **Il ne calcule rien** : les soldes viennent de `/employes/:id/soldes`
 * (`HRP-058`) et les demandes de `/employes/:id/demandes-conge`, chacun sous
 * la portée de sa propre permission. C'est pourquoi les soldes ne s'affichent
 * qu'à qui détient `conges.solde.consulter` — cette permission étant
 * détenue par tout le monde en portée `propre`, sa seule présence ne dit rien
 * (`HRP-062`) : un 404 rendu par le serveur ferme alors la carte sans un mot
 * d'erreur, puisque ce n'en est pas une.
 *
 * Le détail d'une demande est l'écran de décision `LEA-REQ-002`
 * (`HRP-062`) : un lien, et non un second rendu de la même demande.
 */
export function CongesEmploye({ employeId }: { employeId: string }): React.JSX.Element {
  const t = useTranslations('employes.conges');
  const tStatuts = useTranslations('conges.mesDemandes.statuts');
  const permissions = usePermissions();

  const soldes = useListe<SoldeConge>(
    permissions.has(PERMISSIONS.CONGES_SOLDE_CONSULTER) ? `/employes/${employeId}/soldes` : null,
    0,
  );
  const demandes = useListe<DemandeFiche>(`/employes/${employeId}/demandes-conge`, 0);

  return (
    <div className="space-y-6">
      {soldes.items.length > 0 ? (
        <section aria-labelledby="conges-soldes" className="space-y-2">
          <h2 id="conges-soldes" className="text-base font-semibold">
            {t('soldes')}
          </h2>
          <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {soldes.items.map((solde) => (
              <div
                key={solde.typeCongeId}
                className="border-border-soft bg-card shadow-card rounded-xl border p-4"
              >
                <dt className="text-muted-foreground text-sm">{solde.typeCongeLibelle}</dt>
                <dd className="text-lg font-semibold">
                  {t('jours', { jours: enJours(solde.disponibleDemiJournees) })}
                </dd>
                <dd className="text-muted-foreground text-xs">
                  {t('detailSolde', {
                    acquis: enJours(solde.acquisDemiJournees),
                    pris: enJours(solde.prisDemiJournees),
                    attente: enJours(solde.enAttenteDemiJournees),
                  })}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      <section aria-labelledby="conges-demandes" className="space-y-2">
        <h2 id="conges-demandes" className="text-base font-semibold">
          {t('demandes')}
        </h2>
        {demandes.chargement ? (
          <p role="status">{t('chargement')}</p>
        ) : demandes.erreur ? (
          <p role="alert">{t('erreur')}</p>
        ) : demandes.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('aucune')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('colonnes.type')}</TableHead>
                <TableHead>{t('colonnes.periode')}</TableHead>
                <TableHead>{t('colonnes.jours')}</TableHead>
                <TableHead>{t('colonnes.statut')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {demandes.items.map((demande) => (
                <TableRow key={demande.id}>
                  <TableCell>
                    <Link
                      href={`/conges/${demande.id}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {demande.typeLibelle}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {t('periode', {
                      debut: formatDate(demande.debut),
                      fin: formatDate(demande.fin),
                    })}
                  </TableCell>
                  <TableCell>{enQuantite(demande)}</TableCell>
                  <TableCell>{tStatuts(demande.statut.toLowerCase())}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
