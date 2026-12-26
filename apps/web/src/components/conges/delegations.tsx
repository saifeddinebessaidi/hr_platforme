'use client';

import {
  DUREE_DELEGATION_MAX_JOURS,
  PERMISSIONS,
  REFUS_DELEGATION,
  type Delegation,
  type FicheAnnuaire,
  type Paginated,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

/**
 * Délégations de validation des congés (HRP-127, `EXI-CON-06`).
 *
 * **L'état vient du serveur** (`etat`, `actions.revoquer`) : à venir,
 * active, expirée ou révoquée se déduisent des dates sur **son** horloge, et
 * un écran qui les recalculerait dirait « active » à un délégataire que la
 * décision refusera (`HRP-046`, `HRP-069`).
 */

function messageDeRefus(cause: unknown, t: Traduire): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  switch (cause.details?.[0]?.rule) {
    case REFUS_DELEGATION.SOI_MEME:
      return t('refus.soiMeme');
    case REFUS_DELEGATION.DATES:
      return t('refus.dates');
    case REFUS_DELEGATION.PASSEE:
      return t('refus.passee');
    case REFUS_DELEGATION.TROP_LONGUE:
      return t('refus.tropLongue', { maximum: DUREE_DELEGATION_MAX_JOURS });
    case REFUS_DELEGATION.SANS_DROIT:
      return t('refus.sansDroit');
    case REFUS_DELEGATION.COMPTE_INUTILISABLE:
    case REFUS_DELEGATION.SANS_COMPTE:
      return t('refus.sansCompte');
    case REFUS_DELEGATION.CHAINE:
      return t('refus.chaine');
    case REFUS_DELEGATION.CHEVAUCHEMENT:
      return t('refus.chevauchement');
    case REFUS_DELEGATION.TERMINEE:
      return t('refus.terminee');
    default:
      return t('refus.inattendu');
  }
}

/**
 * Le bloc du tableau de bord : mes délégations et, pour les RH, celles de
 * l'entreprise. Chaque partie n'apparaît qu'à qui détient sa permission —
 * l'URL resterait gardée de toute façon (`HRP-031`).
 */
export function DelegationsConges(): React.JSX.Element | null {
  const permissions = usePermissions();
  const gerer = permissions.has(PERMISSIONS.CONGES_DELEGATION_GERER);
  const administrer = permissions.has(PERMISSIONS.CONGES_DELEGATION_ADMINISTRER);
  if (!gerer && !administrer) return null;
  return (
    <div className="space-y-6">
      {gerer ? <ListeDelegations chemin="/conges/delegations" pourAutrui={false} /> : null}
      {administrer ? <ListeDelegations chemin="/conges/delegations/entreprise" pourAutrui /> : null}
    </div>
  );
}

function ListeDelegations({
  chemin,
  pourAutrui,
}: {
  chemin: string;
  pourAutrui: boolean;
}): React.JSX.Element {
  const t = useTranslations('delegations');
  const [liste, setListe] = React.useState<readonly Delegation[] | null>(null);
  const [erreur, setErreur] = React.useState(false);
  const [refus, setRefus] = React.useState<string | null>(null);
  const [version, setVersion] = React.useState(0);
  const titreId = React.useId();

  React.useEffect(() => {
    let vivant = true;
    apiFetch<Delegation[]>(chemin)
      .then((recu) => {
        if (vivant) {
          setListe(recu);
          setErreur(false);
        }
      })
      .catch(() => {
        if (vivant) setErreur(true);
      });
    return () => {
      vivant = false;
    };
  }, [chemin, version]);

  const revoquer = async (delegation: Delegation): Promise<void> => {
    setRefus(null);
    try {
      await apiFetch(`${chemin}/${delegation.id}/revoquer`, { method: 'POST' });
      setVersion((v) => v + 1);
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  return (
    <section aria-labelledby={titreId} className="space-y-3">
      <h2 id={titreId} className="text-lg font-semibold">
        {pourAutrui ? t('titreEntreprise') : t('titre')}
      </h2>
      <p className="text-muted-foreground text-sm">{t('explication')}</p>

      <CreationDelegation
        pourAutrui={pourAutrui}
        chemin={chemin}
        onCree={() => setVersion((v) => v + 1)}
      />

      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}

      {erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {t('chargementEchoue')}
        </p>
      ) : liste === null ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('chargement')}
        </p>
      ) : liste.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucune')}</p>
      ) : (
        <ul className="space-y-2">
          {liste.map((d) => (
            <li
              key={d.id}
              className="border-border-soft bg-card shadow-card flex flex-wrap items-center gap-2 rounded-xl border p-4 text-sm"
            >
              <span>
                {t('ligne', { delegant: d.delegant.nom, delegataire: d.delegataire.nom })}
              </span>
              <span className="text-muted-foreground">
                {t('periode', { debut: formatDate(d.debut), fin: formatDate(d.fin) })}
              </span>
              {/* L'état est **un mot**, pas une couleur (`HRP-054`). */}
              <span className="font-medium">{t(`etats.${d.etat.toLowerCase()}`)}</span>
              {d.actions.revoquer ? (
                <Button type="button" size="sm" variant="outline" onClick={() => void revoquer(d)}>
                  {t('revoquer')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CreationDelegation({
  pourAutrui,
  chemin,
  onCree,
}: {
  pourAutrui: boolean;
  chemin: string;
  onCree: () => void;
}): React.JSX.Element {
  const t = useTranslations('delegations');
  const [ouvert, setOuvert] = React.useState(false);
  const [delegant, setDelegant] = React.useState<FicheAnnuaire | null>(null);
  const [delegataire, setDelegataire] = React.useState<FicheAnnuaire | null>(null);
  const [debut, setDebut] = React.useState('');
  const [fin, setFin] = React.useState('');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [envoi, setEnvoi] = React.useState(false);
  const id = React.useId();

  if (!ouvert) {
    return (
      <Button type="button" onClick={() => setOuvert(true)}>
        {pourAutrui ? t('creerPourAutrui') : t('creer')}
      </Button>
    );
  }

  const soumettre = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!delegataire || (pourAutrui && !delegant)) return;
    setEnvoi(true);
    setRefus(null);
    try {
      await apiFetch(chemin, {
        method: 'POST',
        body: {
          delegataireEmployeId: delegataire.id,
          debut,
          fin,
          ...(pourAutrui && delegant ? { delegantEmployeId: delegant.id } : {}),
        },
      });
      setOuvert(false);
      setDelegant(null);
      setDelegataire(null);
      setDebut('');
      setFin('');
      onCree();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <form
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
      onSubmit={(e) => void soumettre(e)}
    >
      {pourAutrui ? (
        <ChoixPersonne libelle={t('delegant')} choisi={delegant} onChoisir={setDelegant} />
      ) : null}
      <ChoixPersonne libelle={t('delegataire')} choisi={delegataire} onChoisir={setDelegataire} />
      <p className="text-muted-foreground text-xs">{t('conditionDelegataire')}</p>
      <div className="flex flex-wrap gap-3">
        <label className="space-y-1 text-sm" htmlFor={`${id}-debut`}>
          <span className="block">{t('debut')}</span>
          <Input
            id={`${id}-debut`}
            type="date"
            value={debut}
            onChange={(e) => setDebut(e.target.value)}
            required
          />
        </label>
        <label className="space-y-1 text-sm" htmlFor={`${id}-fin`}>
          <span className="block">{t('fin')}</span>
          <Input
            id={`${id}-fin`}
            type="date"
            value={fin}
            onChange={(e) => setFin(e.target.value)}
            required
          />
        </label>
      </div>
      <p className="text-muted-foreground text-xs">
        {t('duree', { maximum: DUREE_DELEGATION_MAX_JOURS })}
      </p>
      {refus ? (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={
            envoi || !delegataire || (pourAutrui && !delegant) || debut === '' || fin === ''
          }
        >
          {t('valider')}
        </Button>
        <Button type="button" variant="outline" onClick={() => setOuvert(false)}>
          {t('annuler')}
        </Button>
      </div>
    </form>
  );
}

/**
 * Une personne cherchée dans l'**annuaire** — le seul chemin de recherche
 * de personnes du produit (`HRP-051`, `HRP-107`), jamais un menu déroulant
 * de mille lignes.
 */
function ChoixPersonne({
  libelle,
  choisi,
  onChoisir,
}: {
  libelle: string;
  choisi: FicheAnnuaire | null;
  onChoisir: (fiche: FicheAnnuaire | null) => void;
}): React.JSX.Element {
  const t = useTranslations('delegations');
  const [recherche, setRecherche] = React.useState('');
  // La réponse garde le terme qu'elle sert : une liste se **déduit** du terme
  // en cours plutôt que d'être vidée par l'effet, et la réponse tardive d'une
  // frappe précédente ne s'affiche pas sous la suivante.
  const [reponse, setReponse] = React.useState<{
    terme: string;
    items: readonly FicheAnnuaire[];
  }>({ terme: '', items: [] });
  const id = React.useId();
  const terme = recherche.trim();
  const resultats =
    choisi === null && terme.length >= 2 && reponse.terme === terme ? reponse.items : [];

  React.useEffect(() => {
    if (choisi !== null || terme.length < 2) return;
    let vivant = true;
    apiFetch<Paginated<FicheAnnuaire>>(`/annuaire?recherche=${encodeURIComponent(terme)}`)
      .then((recu) => {
        if (vivant) setReponse({ terme, items: recu.items });
      })
      .catch(() => {
        if (vivant) setReponse({ terme, items: [] });
      });
    return () => {
      vivant = false;
    };
  }, [terme, choisi]);

  if (choisi !== null) {
    return (
      <p className="flex items-center gap-2 text-sm">
        <span>
          {libelle} : {choisi.prenom} {choisi.nom}
        </span>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChoisir(null)}>
          {t('changer')}
        </Button>
      </p>
    );
  }

  return (
    <div className="space-y-1">
      <label className="block space-y-1 text-sm" htmlFor={`${id}-recherche`}>
        <span className="block">{libelle}</span>
        <Input
          id={`${id}-recherche`}
          value={recherche}
          onChange={(e) => setRecherche(e.target.value)}
        />
      </label>
      {resultats.length > 0 ? (
        <ul className="space-y-1">
          {resultats.slice(0, 10).map((fiche) => (
            <li key={fiche.id}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  onChoisir(fiche);
                  setRecherche('');
                }}
              >
                {fiche.prenom} {fiche.nom} — {fiche.poste}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
