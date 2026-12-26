'use client';

import {
  PAGE_SIZE_DEFAULT,
  VALEUR_AUDIT_MASQUEE,
  differenceAudit,
  type AuditDiffLine,
  type AuditEntryResponse,
  type AuditFiltresResponse,
  type Paginated,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { useRessource, type Traduire } from '@/components/common/ressources';
import type { OptionListe } from '@/components/common/selecteur-ajout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { apiFetch, ApiError, type ClientErrorCode } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/**
 * Écran `CFG-AUD-001` — consultation du journal d'audit (HRP-027).
 *
 * Deux choix qui portent tout l'écran :
 *
 *  • **aucun filtrage côté navigateur.** Les quatre filtres partent à l'API,
 *    qui seule connaît le périmètre du lecteur (`CA-3`). Filtrer ici
 *    supposerait d'avoir d'abord tout téléchargé — c'est-à-dire d'avoir déjà
 *    laissé fuir ce que la portée devait cacher ;
 *  • **la différence est calculée par `differenceAudit`**, partagée avec
 *    l'API, et non ici : c'est une règle de lecture du journal, elle
 *    s'éprouve sans navigateur.
 */

interface Filtres {
  depuis: string;
  jusqua: string;
  acteur: string;
  typeRessource: string;
  action: string;
}

const FILTRES_VIDES: Filtres = {
  depuis: '',
  jusqua: '',
  acteur: '',
  typeRessource: '',
  action: '',
};

function versRequete(filtres: Filtres, page: number): string {
  const parametres = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE_DEFAULT),
  });

  for (const [cle, valeur] of Object.entries(filtres)) {
    if (valeur.trim().length > 0) parametres.set(cle, valeur.trim());
  }

  return `/audit?${parametres.toString()}`;
}

export function JournalAudit(): React.JSX.Element {
  const t = useTranslations('journalAudit');

  const filtresConnus = useRessource<AuditFiltresResponse>('/audit/filtres', 0);
  const nomDe = (id: string | null): string =>
    id === null
      ? t('detail.inconnu')
      : (filtresConnus.valeur?.acteurs.find((acteur) => acteur.id === id)?.nom ?? id);

  const [filtres, setFiltres] = React.useState<Filtres>(FILTRES_VIDES);
  const [saisie, setSaisie] = React.useState<Filtres>(FILTRES_VIDES);
  const [page, setPage] = React.useState(1);

  const [selection, setSelection] = React.useState<AuditEntryResponse | null>(null);
  const [rechargement, setRechargement] = React.useState(0);

  /**
   * Requête en cours, identifiée par son URL. La réponse porte la sienne :
   * l'état de chargement s'en **déduit** au lieu d'être posé dans l'effet.
   * C'est ce qui évite le rendu en cascade qu'un `setState` synchrone dans un
   * effet provoque — et qui garantit qu'une réponse en retard n'écrase pas
   * l'affichage d'un filtre déjà changé.
   */
  const requete = `${versRequete(filtres, page)}#${rechargement}`;

  const [reponse, setReponse] = React.useState<{
    requete: string;
    page?: Paginated<AuditEntryResponse>;
    erreur?: ClientErrorCode;
  } | null>(null);

  React.useEffect(() => {
    const controleur = new AbortController();

    apiFetch<Paginated<AuditEntryResponse>>(versRequete(filtres, page), {
      signal: controleur.signal,
    })
      .then((resultat) => setReponse({ requete, page: resultat }))
      .catch((cause: unknown) => {
        if (controleur.signal.aborted) return;
        setReponse({
          requete,
          erreur: cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR',
        });
      });

    return () => controleur.abort();
  }, [filtres, page, requete]);

  const chargement = reponse?.requete !== requete;
  const resultat = reponse?.requete === requete ? (reponse.page ?? null) : null;
  const erreur = reponse?.requete === requete ? reponse.erreur : undefined;

  const colonnes: readonly DataTableColumn<AuditEntryResponse>[] = [
    {
      key: 'occurredAt',
      header: t('colonnes.horodatage'),
      cell: (entree) => formatDateTime(entree.occurredAt),
    },
    {
      key: 'actorUserId',
      header: t('colonnes.acteur'),
      cell: (entree) => nomDe(entree.actorUserId),
    },
    { key: 'action', header: t('colonnes.action'), cell: (entree) => enClair(entree.action, t) },
    {
      key: 'resource',
      header: t('colonnes.ressource'),
      cell: (entree) => enClair(entree.resourceType, t),
    },
  ];

  function appliquer(evenement: React.FormEvent): void {
    evenement.preventDefault();
    setPage(1);
    setFiltres(saisie);
  }

  function reinitialiser(): void {
    setPage(1);
    setSaisie(FILTRES_VIDES);
    setFiltres(FILTRES_VIDES);
  }

  const champ = (cle: keyof Filtres, type: 'date'): React.JSX.Element => (
    <div className="space-y-1">
      <Label htmlFor={`filtre-${cle}`}>{t(`filtres.${cle}`)}</Label>
      <Input
        id={`filtre-${cle}`}
        type={type}
        value={saisie[cle]}
        onChange={(evenement) => setSaisie({ ...saisie, [cle]: evenement.target.value })}
      />
    </div>
  );

  const choix = (cle: keyof Filtres, options: readonly OptionListe[]): React.JSX.Element => (
    <div className="space-y-1">
      <Label htmlFor={`filtre-${cle}`}>{t(`filtres.${cle}`)}</Label>
      <Select
        id={`filtre-${cle}`}
        value={saisie[cle]}
        onChange={(evenement) => setSaisie({ ...saisie, [cle]: evenement.target.value })}
      >
        <option value="">{t('filtres.tous')}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </div>
  );

  return (
    <div className="space-y-6">
      <form
        aria-label={t('filtres.titre')}
        onSubmit={appliquer}
        className="border-border-soft bg-card shadow-card grid gap-4 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        {champ('depuis', 'date')}
        {champ('jusqua', 'date')}
        {choix(
          'acteur',
          (filtresConnus.valeur?.acteurs ?? []).map(({ id, nom }) => ({ value: id, label: nom })),
        )}
        {choix('typeRessource', enOptions(filtresConnus.valeur?.typesRessource, t))}
        {choix('action', enOptions(filtresConnus.valeur?.actions, t))}

        <div className="flex items-end gap-2">
          <Button type="submit">{t('filtres.appliquer')}</Button>
          <Button type="button" variant="ghost" onClick={reinitialiser}>
            {t('filtres.reinitialiser')}
          </Button>
        </div>
      </form>

      <p aria-live="polite" className="text-muted-foreground text-sm">
        {t('filtres.resultats', { total: resultat?.total ?? 0 })}
      </p>

      <DataTable
        columns={colonnes}
        rows={resultat?.items ?? []}
        rowKey={(entree) => entree.id}
        caption={t('legende')}
        total={resultat?.total ?? 0}
        page={page}
        pageSize={resultat?.pageSize ?? PAGE_SIZE_DEFAULT}
        onPageChange={setPage}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={() => setRechargement((valeur) => valeur + 1)}
        emptyDescription={t('vide')}
        rowActions={(entree) => (
          <Button variant="ghost" size="sm" onClick={() => setSelection(entree)}>
            {t('detail.ouvrir')}
          </Button>
        )}
      />

      <DetailEntree
        entree={selection}
        acteur={nomDe(selection?.actorUserId ?? null)}
        onClose={() => setSelection(null)}
      />
    </div>
  );
}

/** `demande_conge` → « Demande conge » : le code reste reconnaissable, sans souligné. */
/** Les évènements de connexion portent un code technique en anglais. */
const CODES_CONNEXION: ReadonlySet<string> = new Set([
  'auth.account.locked',
  'auth.login.failed',
  'auth.login.succeeded',
  'auth.logout',
  'auth.mfa.backup_code_used',
  'auth.mfa.challenge_failed',
  'auth.mfa.disabled',
  'auth.mfa.enabled',
  'auth.mfa.setup_started',
  'auth.password_reset.completed',
  'auth.password_reset.failed',
  'auth.password_reset.requested',
  'auth.sessions.revoked',
]);

function enClair(code: string, t: Traduire): string {
  if (CODES_CONNEXION.has(code)) return t(`connexion.${code.slice(5).replaceAll('.', '_')}`);
  const mots = code.replaceAll('_', ' ');
  return mots.charAt(0).toUpperCase() + mots.slice(1);
}

function enOptions(codes: readonly string[] | undefined, t: Traduire): OptionListe[] {
  return (codes ?? []).map((code) => ({ value: code, label: enClair(code, t) }));
}

/** Vue détaillée : la différence champ par champ (`CA-2`, `CA-4`). */
function DetailEntree({
  entree,
  acteur,
  onClose,
}: {
  entree: AuditEntryResponse | null;
  acteur: string;
  onClose: () => void;
}): React.JSX.Element | null {
  const t = useTranslations('journalAudit');
  if (!entree) return null;

  const lignes = differenceAudit(entree);

  return (
    <Dialog open onOpenChange={(ouvert) => !ouvert && onClose()}>
      <DialogContent closeLabel={t('detail.fermer')} className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('detail.titre')}</DialogTitle>
        </DialogHeader>

        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Entree libelle={t('colonnes.horodatage')} valeur={formatDateTime(entree.occurredAt)} />
          <Entree libelle={t('detail.acteur')} valeur={acteur} />
          <Entree libelle={t('detail.roles')} valeur={entree.actorRoles.join(', ')} />
          <Entree libelle={t('colonnes.action')} valeur={enClair(entree.action, t)} />
          <Entree
            libelle={t('colonnes.ressource')}
            valeur={[enClair(entree.resourceType, t), entree.resourceId]
              .filter(Boolean)
              .join(' · ')}
          />
          <Entree libelle={t('detail.motif')} valeur={entree.reason} />
          <Entree libelle={t('detail.adresse')} valeur={entree.ipAddress} />
          <Entree libelle={t('detail.correlation')} valeur={entree.traceId} />
        </dl>

        <h3 className="mt-4 text-sm font-semibold">{t('detail.differences')}</h3>

        {lignes.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('detail.aucuneDifference')}</p>
        ) : (
          <ul className="divide-border mt-2 divide-y text-sm">
            {lignes.map((ligne) => (
              <LigneDifference key={ligne.champ} ligne={ligne} />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function LigneDifference({ ligne }: { ligne: AuditDiffLine }): React.JSX.Element {
  const t = useTranslations('journalAudit');

  return (
    <li className="grid gap-1 py-2 sm:grid-cols-3 sm:gap-4">
      <span className="font-medium">{ligne.champ}</span>
      <span>
        <span className="text-muted-foreground sr-only sm:not-sr-only sm:mr-1">
          {t('detail.avant')}
        </span>
        <Valeur valeur={ligne.avant} masque={ligne.masque} />
      </span>
      <span>
        <span className="text-muted-foreground sr-only sm:not-sr-only sm:mr-1">
          {t('detail.apres')}
        </span>
        <Valeur valeur={ligne.apres} masque={ligne.masque} />
      </span>
    </li>
  );
}

/**
 * Une valeur du journal.
 *
 * Masquée, elle garde sa place et porte son explication : voir qu'un champ a
 * changé sans en voir la valeur est exactement ce que `CA-4` demande.
 */
function Valeur({ valeur, masque }: { valeur: unknown; masque: boolean }): React.JSX.Element {
  const t = useTranslations('journalAudit');

  if (masque) {
    return (
      <span className="text-muted-foreground" title={t('detail.valeurMasquee')}>
        {VALEUR_AUDIT_MASQUEE}
        <span className="sr-only"> {t('detail.valeurMasquee')}</span>
      </span>
    );
  }

  if (valeur === undefined || valeur === null) {
    return <span className="text-muted-foreground">{t('detail.inconnu')}</span>;
  }

  return <span>{typeof valeur === 'string' ? valeur : JSON.stringify(valeur)}</span>;
}

function Entree({
  libelle,
  valeur,
}: {
  libelle: string;
  valeur: string | null;
}): React.JSX.Element {
  const t = useTranslations('journalAudit');

  return (
    <div>
      <dt className="text-muted-foreground">{libelle}</dt>
      <dd className="break-all">{valeur && valeur.length > 0 ? valeur : t('detail.inconnu')}</dd>
    </div>
  );
}
