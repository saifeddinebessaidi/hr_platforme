'use client';

import {
  GARDE_DERNIER_ADMINISTRATEUR,
  GARDE_DERNIER_PROPRIETAIRE,
  PAGE_SIZE_DEFAULT,
  USER_STATUSES,
  invitationSchema,
  totalAReaffecter,
  type DepartementFiche,
  type InvitationsResponse,
  type Paginated,
  type ResultatChangementStatut,
  type RoleAttribuable,
  type TravailEnAttente,
  type SiteFiche,
  type UserStatut,
  type UtilisateurAdmin,
} from '@hrp/shared';
import { KeyRound, Send, ShieldCheck, UserCheck, UserPlus, UserX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { FormField } from '@/components/common/form-field';
import { useListe } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ApiError, RESEAU, apiFetch, type ClientErrorCode } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { BadgeStatut } from '@/components/ui/badge';
import { ChoixRoles, rolesComplets, type RoleChoisi } from './choix-roles';

/**
 * Écran `PLT-USR-001` — administration des comptes et de leurs rôles (HRP-024).
 *
 * Trois partis pris portent l'écran :
 *
 *  • **aucun filtrage côté navigateur** (`CA-1`) : recherche et filtres
 *    partent à l'API, qui seule compte juste. Filtrer ici supposerait d'avoir
 *    téléchargé tous les comptes, et le total afficherait un chiffre faux dès
 *    la deuxième page ;
 *  • **le jeu de rôles s'envoie en entier**, jamais par delta : la boîte de
 *    dialogue montre un état, on le modifie, et ce qu'on voit est ce qui
 *    part. Un « ajouter / retirer » se serait désynchronisé dès deux onglets ;
 *  • **les garde-fous sont dits en français** : un 409 « dernier
 *    Propriétaire » doit expliquer pourquoi, sinon l'administrateur conclut à
 *    une panne et recommence.
 */

interface Filtres {
  recherche: string;
  statut: UserStatut | '';
  role: string;
}

const FILTRES_VIDES: Filtres = { recherche: '', statut: '', role: '' };

function versRequete(filtres: Filtres, page: number): string {
  const parametres = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE_DEFAULT),
  });

  if (filtres.recherche.trim().length > 0) parametres.set('recherche', filtres.recherche.trim());
  if (filtres.statut) parametres.set('statut', filtres.statut);
  if (filtres.role) parametres.set('role', filtres.role);

  return `/utilisateurs?${parametres.toString()}`;
}

export function ListeUtilisateurs(): React.JSX.Element {
  const t = useTranslations('utilisateurs');
  const tRoles = useTranslations('roles');
  const tErreurs = useTranslations('erreurs');

  const [filtres, setFiltres] = React.useState<Filtres>(FILTRES_VIDES);
  const [saisie, setSaisie] = React.useState<Filtres>(FILTRES_VIDES);
  const [page, setPage] = React.useState(1);
  const [version, setVersion] = React.useState(0);

  /** Compte dont on modifie les rôles, et le jeu en cours d'édition. */
  const [edition, setEdition] = React.useState<{
    compte: UtilisateurAdmin;
    roles: readonly RoleChoisi[];
  } | null>(null);

  /** Compte dont on s'apprête à couper l'accès, et le motif saisi (`HRP-025`). */
  const [coupure, setCoupure] = React.useState<{ compte: UtilisateurAdmin; motif: string } | null>(
    null,
  );

  /** Invitation en cours de saisie, avec le dernier refus. */
  const [invitation, setInvitation] = React.useState<{
    email: string;
    roles: readonly RoleChoisi[];
    erreur?: string;
  } | null>(null);

  /** Rôles attribuables, ceux créés par l'entreprise compris (`HRP-098`). */
  const roles = useListe<RoleAttribuable>('/utilisateurs/roles', 0);
  const boiteOuverte = edition !== null || invitation !== null;
  const departements = useListe<DepartementFiche>(boiteOuverte ? '/departements' : null, 0);
  const sites = useListe<SiteFiche>(boiteOuverte ? '/sites' : null, 0);
  const references = { departements: departements.items, sites: sites.items };

  const [enCours, setEnCours] = React.useState(false);
  const [erreurAction, setErreurAction] = React.useState<string | null>(null);
  const [succes, setSucces] = React.useState<string | null>(null);
  /** Travail laissé en plan par le compte coupé (`HRP-025`, CA-5). */
  const [aReaffecter, setAReaffecter] = React.useState<readonly TravailEnAttente[]>([]);

  /**
   * Requête en cours, identifiée par son URL : l'état de chargement s'en
   * **déduit** au lieu d'être posé dans l'effet. Une réponse en retard
   * n'écrase donc pas l'affichage d'un filtre déjà changé.
   */
  const requete = `${versRequete(filtres, page)}#${String(version)}`;

  const [reponse, setReponse] = React.useState<{
    requete: string;
    page?: Paginated<UtilisateurAdmin>;
    erreur?: ClientErrorCode;
  } | null>(null);

  React.useEffect(() => {
    const controleur = new AbortController();

    apiFetch<Paginated<UtilisateurAdmin>>(versRequete(filtres, page), {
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

  /** Rejoue la liste au serveur après une écriture, plutôt que de la recomposer. */
  function recharger(): void {
    setVersion((precedente) => precedente + 1);
  }

  async function agir<T>(appel: () => Promise<T>, message: string): Promise<T | undefined> {
    setEnCours(true);
    setErreurAction(null);
    setSucces(null);
    setAReaffecter([]);
    try {
      const resultat = await appel();
      setSucces(message);
      recharger();
      return resultat;
    } catch (cause) {
      setErreurAction(messageDErreur(cause, { t, tErreurs }));
      return undefined;
    } finally {
      setEnCours(false);
    }
  }

  /**
   * Coupe l'accès, puis annonce ce que le compte laisse en plan (`CA-5`).
   *
   * Le signalement arrive **après** la coupure et ne la conditionne pas :
   * désactiver est souvent un geste d'urgence, et subordonner l'arrêt d'un
   * accès à une réaffectation préalable serait exactement le délai qu'on
   * cherche à éviter.
   */
  async function couper(): Promise<void> {
    if (!coupure) return;
    const compte = coupure.compte;
    const motif = coupure.motif.trim();

    const resultat = await agir(
      () =>
        apiFetch<ResultatChangementStatut<UtilisateurAdmin>>(`/utilisateurs/${compte.id}/statut`, {
          method: 'PATCH',
          body: { statut: 'DISABLED', ...(motif.length > 0 ? { motif } : {}) },
        }),
      t('succesDesactivation'),
    );

    setCoupure(null);
    if (resultat) setAReaffecter(resultat.reaffectations);
  }

  const reactiver = (compte: UtilisateurAdmin) =>
    agir(
      () =>
        apiFetch(`/utilisateurs/${compte.id}/statut`, {
          method: 'PATCH',
          body: { statut: 'ACTIVE' },
        }),
      t('succesReactivation'),
    );

  const reinitialiser = (compte: UtilisateurAdmin) =>
    agir(
      () => apiFetch(`/utilisateurs/${compte.id}/reinitialiser-mot-de-passe`, { method: 'POST' }),
      t('succesReinitialisation'),
    );

  const renvoyerInvitation = (compte: UtilisateurAdmin) =>
    agir(
      () =>
        apiFetch(`/utilisateurs/invitations/${compte.invitationEnAttente?.id ?? ''}/renvoyer`, {
          method: 'POST',
        }),
      t('succesRenvoi'),
    );

  async function enregistrerRoles(): Promise<void> {
    if (!edition) return;
    const compte = edition.compte;
    await agir(
      () =>
        apiFetch(`/utilisateurs/${compte.id}/roles`, {
          method: 'PATCH',
          body: { roles: edition.roles },
        }),
      t('succesRoles'),
    );
    setEdition(null);
  }

  /** Invite une adresse ; un refus nommé reste dans la boîte de dialogue. */
  async function inviter(): Promise<void> {
    if (!invitation) return;
    const email = invitation.email.trim().toLowerCase();
    if (!invitationSchema.safeParse({ email, roles: invitation.roles }).success) {
      setInvitation({ ...invitation, erreur: t('invitation.erreurAdresse') });
      return;
    }

    setEnCours(true);
    setErreurAction(null);
    setSucces(null);
    setAReaffecter([]);
    try {
      const { refusees } = await apiFetch<InvitationsResponse>('/utilisateurs/invitations', {
        method: 'POST',
        body: { invitations: [{ email, roles: invitation.roles }] },
      });
      const refus = refusees[0];
      if (refus) {
        setInvitation({ ...invitation, erreur: t(`invitation.refus.${refus.raison}`) });
        return;
      }
      setInvitation(null);
      setSucces(t('invitation.succes', { email }));
      recharger();
    } catch (cause) {
      setInvitation({ ...invitation, erreur: messageDErreur(cause, { t, tErreurs }) });
    } finally {
      setEnCours(false);
    }
  }

  const libelleRole = (code: string): string =>
    tRoles.has(code) ? tRoles(code) : (roles.items.find((r) => r.code === code)?.libelle ?? code);

  const colonnes: readonly DataTableColumn<UtilisateurAdmin>[] = [
    { key: 'nom', header: t('colonnes.nom'), cell: (ligne) => ligne.nom },
    { key: 'email', header: t('colonnes.email'), cell: (ligne) => ligne.email },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      cell: (ligne) => (
        <BadgeStatut statut={ligne.statut}>
          {t(`statuts.${ligne.statut.toLowerCase()}`)}
        </BadgeStatut>
      ),
    },
    {
      key: 'roles',
      header: t('colonnes.roles'),
      cell: (ligne) =>
        ligne.roles.length === 0
          ? t('aucunRole')
          : ligne.roles
              .map(
                (role) => `${libelleRole(role.code)} (${t(`portees.${role.scope.toLowerCase()}`)})`,
              )
              .join(', '),
    },
    {
      key: 'derniereConnexion',
      header: t('colonnes.derniereConnexion'),
      cell: (ligne) =>
        ligne.derniereConnexion ? formatDateTime(ligne.derniereConnexion) : t('jamais'),
    },
  ];

  function appliquer(evenement: React.FormEvent): void {
    evenement.preventDefault();
    setPage(1);
    setFiltres(saisie);
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <Button
          type="button"
          onClick={() => {
            setErreurAction(null);
            setSucces(null);
            setInvitation({ email: '', roles: [] });
          }}
        >
          <UserPlus aria-hidden="true" />
          {t('invitation.ouvrir')}
        </Button>
      </div>

      <form
        aria-label={t('filtres.titre')}
        onSubmit={appliquer}
        className="border-border-soft bg-card shadow-card grid gap-4 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="space-y-1">
          <Label htmlFor="filtre-recherche">{t('filtres.recherche')}</Label>
          <Input
            id="filtre-recherche"
            type="search"
            value={saisie.recherche}
            onChange={(evenement) => setSaisie({ ...saisie, recherche: evenement.target.value })}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="filtre-statut">{t('filtres.statut')}</Label>
          <Select
            id="filtre-statut"
            value={saisie.statut}
            onChange={(evenement) =>
              setSaisie({ ...saisie, statut: evenement.target.value as UserStatut | '' })
            }
          >
            <option value="">{t('filtres.tousStatuts')}</option>
            {USER_STATUSES.map((statut) => (
              <option key={statut} value={statut}>
                {t(`statuts.${statut.toLowerCase()}`)}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1">
          <Label htmlFor="filtre-role">{t('filtres.role')}</Label>
          <Select
            id="filtre-role"
            value={saisie.role}
            onChange={(evenement) => setSaisie({ ...saisie, role: evenement.target.value })}
          >
            <option value="">{t('filtres.tousRoles')}</option>
            {roles.items.map((role) => (
              <option key={role.code} value={role.code}>
                {libelleRole(role.code)}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-end gap-2">
          <Button type="submit">{t('filtres.appliquer')}</Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setPage(1);
              setSaisie(FILTRES_VIDES);
              setFiltres(FILTRES_VIDES);
            }}
          >
            {t('filtres.reinitialiser')}
          </Button>
        </div>
      </form>

      {erreurAction ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreurAction}
        </p>
      ) : null}

      {succes ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {succes}
        </p>
      ) : null}

      {aReaffecter.length > 0 ? (
        <div
          role="note"
          className="border-border bg-muted/40 space-y-1 rounded-md border px-3 py-2 text-sm"
        >
          <p className="font-medium">
            {t('reaffectation.titre', { total: totalAReaffecter(aReaffecter) })}
          </p>
          <ul className="list-inside list-disc">
            {aReaffecter.map((travail) => (
              <li key={`${travail.domaine}.${travail.type}`}>
                {t('reaffectation.ligne', {
                  domaine: travail.domaine,
                  type: travail.type,
                  nombre: travail.nombre,
                })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p aria-live="polite" className="text-muted-foreground text-sm">
        {t('resultats', { total: resultat?.total ?? 0 })}
      </p>

      <DataTable
        columns={colonnes}
        rows={resultat?.items ?? []}
        rowKey={(ligne) => ligne.id}
        caption={t('legende')}
        total={resultat?.total ?? 0}
        page={page}
        onPageChange={setPage}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={recharger}
        emptyDescription={t('aucunCompte')}
        rowActions={(ligne) => (
          <div className="flex justify-end gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('actions.roles')}
              title={t('actions.roles')}
              disabled={enCours}
              onClick={() =>
                setEdition({
                  compte: ligne,
                  roles: ligne.roles.map(({ code, scope, scopeRef }) => ({
                    code,
                    scope,
                    scopeRef,
                  })),
                })
              }
            >
              <ShieldCheck aria-hidden="true" className="size-4" />
            </Button>

            {ligne.invitationEnAttente ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('actions.renvoyer')}
                title={t('actions.renvoyer')}
                disabled={enCours}
                onClick={() => void renvoyerInvitation(ligne)}
              >
                <Send aria-hidden="true" className="size-4" />
              </Button>
            ) : null}

            {ligne.statut === 'ACTIVE' ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('actions.reinitialiser')}
                title={t('actions.reinitialiser')}
                disabled={enCours}
                onClick={() => void reinitialiser(ligne)}
              >
                <KeyRound aria-hidden="true" className="size-4" />
              </Button>
            ) : null}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={
                ligne.statut === 'DISABLED' ? t('actions.reactiver') : t('actions.desactiver')
              }
              title={ligne.statut === 'DISABLED' ? t('actions.reactiver') : t('actions.desactiver')}
              disabled={enCours}
              onClick={() =>
                ligne.statut === 'DISABLED'
                  ? void reactiver(ligne)
                  : setCoupure({ compte: ligne, motif: '' })
              }
            >
              {ligne.statut === 'DISABLED' ? (
                <UserCheck aria-hidden="true" className="size-4" />
              ) : (
                <UserX aria-hidden="true" className="size-4" />
              )}
            </Button>
          </div>
        )}
      />

      <Dialog open={coupure !== null} onOpenChange={(ouvert) => !ouvert && setCoupure(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>{t('coupure.titre')}</DialogTitle>
            <DialogDescription>
              {coupure ? t('coupure.sousTitre', { email: coupure.compte.email }) : ''}
            </DialogDescription>
          </DialogHeader>

          {/*
            L'avertissement est **au-dessus** du champ, pas à côté du bouton :
            il doit être lu avant qu'on écrive, pas au moment de cliquer.
          */}
          <p role="note" className="text-muted-foreground text-sm">
            {t('coupure.avertissement')}
          </p>

          <div className="space-y-1">
            <Label htmlFor="motif-coupure">{t('coupure.motif')}</Label>
            <Input
              id="motif-coupure"
              value={coupure?.motif ?? ''}
              onChange={(evenement) =>
                setCoupure((precedente) =>
                  precedente ? { ...precedente, motif: evenement.target.value } : precedente,
                )
              }
            />
            <p className="text-muted-foreground text-xs">{t('coupure.aideMotif')}</p>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setCoupure(null)}>
              {t('dialogue.annuler')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={enCours}
              onClick={() => void couper()}
            >
              {t('coupure.confirmer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={edition !== null} onOpenChange={(ouvert) => !ouvert && setEdition(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>{t('dialogue.titre')}</DialogTitle>
            <DialogDescription>
              {edition ? t('dialogue.sousTitre', { email: edition.compte.email }) : ''}
            </DialogDescription>
          </DialogHeader>

          {roles.erreur ? <p role="alert">{tErreurs(roles.erreur)}</p> : null}
          <ChoixRoles
            attribuables={roles.items}
            libelle={libelleRole}
            valeur={edition?.roles ?? []}
            references={references}
            onChange={(choisis) => {
              if (edition) setEdition({ ...edition, roles: choisis });
            }}
          />

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEdition(null)}>
              {t('dialogue.annuler')}
            </Button>
            <Button
              type="button"
              disabled={enCours || !rolesComplets(edition?.roles ?? [])}
              onClick={() => void enregistrerRoles()}
            >
              {t('dialogue.enregistrer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={invitation !== null} onOpenChange={(ouvert) => !ouvert && setInvitation(null)}>
        <DialogContent closeLabel={t('dialogue.fermer')}>
          <DialogHeader>
            <DialogTitle>{t('invitation.titre')}</DialogTitle>
            <DialogDescription>{t('invitation.sousTitre')}</DialogDescription>
          </DialogHeader>

          <FormField
            id="invitation-email"
            label={t('invitation.email')}
            required
            error={invitation?.erreur}
          >
            <Input
              type="email"
              autoComplete="off"
              value={invitation?.email ?? ''}
              onChange={(evenement) =>
                setInvitation({ email: evenement.target.value, roles: invitation?.roles ?? [] })
              }
            />
          </FormField>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('invitation.roles')}</legend>
            <p className="text-muted-foreground text-xs">{t('invitation.aideRoles')}</p>
            <ChoixRoles
              attribuables={roles.items}
              libelle={libelleRole}
              valeur={invitation?.roles ?? []}
              references={references}
              onChange={(choisis) =>
                setInvitation({ email: invitation?.email ?? '', roles: choisis })
              }
            />
          </fieldset>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setInvitation(null)}>
              {t('dialogue.annuler')}
            </Button>
            <Button
              type="button"
              disabled={enCours || !rolesComplets(invitation?.roles ?? [])}
              onClick={() => void inviter()}
            >
              {t('invitation.envoyer')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type Traduire = (cle: string, params?: Record<string, string | number>) => string;

function messageDErreur(
  cause: unknown,
  { t, tErreurs }: { t: Traduire; tErreurs: Traduire },
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  // Les garde-fous se disent en français. Un « conflit » laisserait croire à
  // une panne, et l'administrateur recommencerait.
  const regle = cause.details?.[0]?.rule;
  if (regle === GARDE_DERNIER_PROPRIETAIRE) return t('erreurs.dernierProprietaire');
  if (regle === GARDE_DERNIER_ADMINISTRATEUR) return t('erreurs.dernierAdministrateur');
  if (regle === 'deja-dans-cet-etat') return t('erreurs.dejaDansCetEtat');
  if (regle === 'invitation-non-acceptee') return t('erreurs.invitationNonAcceptee');
  if (regle === 'compte-non-actif') return t('erreurs.compteNonActif');

  if (cause.code === 'VALIDATION_FAILED') return t('erreurs.saisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
