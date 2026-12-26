'use client';

import {
  PERMISSIONS,
  REFUS_NOM_DE_ROLE,
  ROLES,
  cleLibelle,
  codeDeRole,
  diffPermissions,
  diffVide,
  permissionsDOrigine,
  roleModifiable,
  type ApercuMatrice,
  type DomaineMatrice,
  type MatriceRoles,
  type Permission,
  type RoleMatrice,
} from '@hrp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { useActionsAvec, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Badge } from '@/components/ui/badge';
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
import { Select } from '@/components/ui/select';
import { ApiError, apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Écran `CFG-ROL-001` — rôles et permissions (`HRP-098`, `EXI-CFG-02`).
 *
 * **Un rôle à la fois, et la matrice pour comparer.** On vient ici dire « ce
 * que mon responsable RH a le droit de faire » : le rôle est donc l'entrée.
 * La matrice entière reste, en lecture, dans la seconde vue (`CA-1`).
 *
 * **La lecture seule a trois causes et trois messages** (`HRP-077`) : rôle
 * d'administration, rôle Employé, droit de configurer manquant.
 *
 * **Rien ne s'enregistre sans aperçu** (`HRP-057`), et chaque permission
 * sensible se confirme **nommément** (`CA-3`) — le serveur exige les codes.
 *
 * **L'avertissement de verrouillage vient du serveur** et non d'une règle
 * rejouée ici (`HRP-070`).
 */

const VUES = ['roles', 'matrice'] as const;
type Vue = (typeof VUES)[number];

export function MatriceRolesEcran(): React.JSX.Element {
  const t = useTranslations('matriceRoles');
  const tErreurs = useTranslations('erreurs');
  const droits = usePermissions();
  const peutConfigurer = droits.has(PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const matrice = useRessource<MatriceRoles>('/roles/matrice', version);
  /** Gardée pendant un rechargement : l'écran ne clignote pas à chaque geste. */
  const [derniere, setDerniere] = React.useState<MatriceRoles | null>(null);
  if (matrice.valeur && matrice.valeur !== derniere) setDerniere(matrice.valeur);

  const [vue, setVue] = React.useState<Vue>('roles');
  const [choisi, setChoisi] = React.useState<string | null>(null);
  const [recherche, setRecherche] = React.useState('');
  /** Rôle dont part le nouveau rôle ; `null` : boîte fermée. */
  const [source, setSource] = React.useState<string | null>(null);

  const actions = useActionsAvec(
    () => setVersion((precedente) => precedente + 1),
    (cause) => traduire(cause, tErreurs, t),
  );

  const roles = derniere?.roles ?? [];
  const role =
    roles.find((candidat) => candidat.id === choisi) ??
    roles.find((candidat) => candidat.code === ROLES.HR_MANAGER) ??
    roles[0] ??
    null;

  const terme = cleLibelle(recherche);
  const domaines = (derniere?.domaines ?? [])
    .map((domaine) => ({
      ...domaine,
      permissions: domaine.permissions.filter(
        (permission) =>
          terme === '' ||
          cleLibelle(permission.libelle).includes(terme) ||
          permission.code.includes(terme),
      ),
    }))
    .filter((domaine) => domaine.permissions.length > 0);

  function ouvrir(id: string): void {
    setChoisi(id);
    setVue('roles');
    actions.oublier();
  }

  async function creer(origine: RoleMatrice, libelle: string): Promise<boolean> {
    let cree: RoleMatrice | null = null;
    const fait = await actions.agir(
      async () => {
        cree = await apiFetch<RoleMatrice>(`/roles/${origine.id}/dupliquer`, {
          method: 'POST',
          body: {
            code: codeDeRole(
              libelle,
              roles.map((existant) => existant.code),
            ),
            libelle,
          },
        });
      },
      t('cree', { role: libelle }),
    );
    if (fait && cree) setChoisi((cree as RoleMatrice).id);
    return fait;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
          <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
        </div>
        {peutConfigurer && role ? (
          <Button onClick={() => setSource(role.id)}>
            <Plus aria-hidden="true" />
            {t('nouveau')}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div role="tablist" aria-label={t('vues.legende')} className="flex flex-wrap gap-1">
          {VUES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              role="tab"
              id={`vue-${candidate}`}
              aria-selected={vue === candidate}
              aria-controls={`panneau-${candidate}`}
              onClick={() => setVue(candidate)}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium',
                vue === candidate
                  ? 'bg-primary text-primary-foreground'
                  : 'hover:bg-muted text-muted-foreground',
              )}
            >
              {t(`vues.${candidate}`)}
            </button>
          ))}
        </div>

        <div className="w-full max-w-sm space-y-1">
          <label className="block text-sm font-semibold" htmlFor="matrice-recherche">
            {t('recherche')}
          </label>
          <Input
            id="matrice-recherche"
            type="search"
            value={recherche}
            onChange={(evenement) => setRecherche(evenement.target.value)}
          />
        </div>
      </div>

      {matrice.chargement && !derniere ? <p role="status">{t('chargement')}</p> : null}
      {matrice.erreur ? <p role="alert">{tErreurs(matrice.erreur)}</p> : null}
      {actions.erreur && source === null ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {actions.erreur}
        </p>
      ) : null}
      {actions.succes ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {actions.succes}
        </p>
      ) : null}

      <div role="tabpanel" id={`panneau-${vue}`} aria-labelledby={`vue-${vue}`}>
        {vue === 'roles' && role ? (
          <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
            <ul aria-label={t('listeRoles')} className="space-y-2">
              {roles.map((candidat) => (
                <li key={candidat.id}>
                  <button
                    type="button"
                    aria-pressed={candidat.id === role.id}
                    onClick={() => ouvrir(candidat.id)}
                    className={cn(
                      'border-border-soft bg-card shadow-card hover:bg-muted w-full space-y-1 rounded-xl border p-3 text-left text-sm',
                      candidat.id === role.id && 'border-primary ring-primary ring-1',
                    )}
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">{candidat.libelle}</span>
                      <EtatRole role={candidat} />
                    </span>
                    <span className="text-muted-foreground block text-xs">
                      {t('resumeRole', {
                        permissions: candidat.permissions.length,
                        comptes: candidat.comptesActifs,
                      })}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <EditionRole
              // Une autre origine, une autre saisie : l'état naît de la clé.
              key={`${role.id}:${role.permissions.join()}`}
              role={role}
              domaines={domaines}
              tous={derniere?.domaines ?? []}
              peutConfigurer={peutConfigurer}
              actions={actions}
              dupliquer={() => setSource(role.id)}
              supprime={() => setChoisi(null)}
            />
          </div>
        ) : null}

        {vue === 'matrice' && derniere ? (
          <TableMatrice roles={roles} domaines={domaines} ouvrir={ouvrir} />
        ) : null}
      </div>

      {source !== null ? (
        <NouveauRole
          roles={roles}
          depart={source}
          erreur={actions.erreur}
          enCours={actions.enCours}
          creer={creer}
          fermer={() => {
            setSource(null);
            actions.oublier();
          }}
          termine={() => {
            setSource(null);
            setVue('roles');
          }}
        />
      ) : null}
    </div>
  );
}

function EtatRole({ role }: { role: RoleMatrice }): React.JSX.Element {
  const t = useTranslations('matriceRoles');
  if (!role.systeme) return <Badge ton="marque">{t('etat.personnalise')}</Badge>;
  if (role.ajuste) return <Badge ton="attente">{t('etat.ajuste')}</Badge>;
  if (!roleModifiable(role)) return <Badge>{t('etat.verrouille')}</Badge>;
  return <Badge>{t('etat.fourni')}</Badge>;
}

/** Le détail d'un rôle : ses permissions par domaine, l'aperçu, l'enregistrement. */
function EditionRole({
  role,
  domaines,
  tous,
  peutConfigurer,
  actions,
  dupliquer,
  supprime,
}: {
  role: RoleMatrice;
  /** Domaines retenus par la recherche. */
  domaines: readonly DomaineMatrice[];
  tous: readonly DomaineMatrice[];
  peutConfigurer: boolean;
  actions: ReturnType<typeof useActionsAvec>;
  dupliquer: () => void;
  supprime: () => void;
}): React.JSX.Element {
  const t = useTranslations('matriceRoles');
  const [choix, setChoix] = React.useState<ReadonlySet<Permission>>(new Set(role.permissions));
  const [apercu, setApercu] = React.useState<ApercuMatrice | null>(null);
  const [confirmees, setConfirmees] = React.useState<ReadonlySet<Permission>>(new Set());
  const [erreurApercu, setErreurApercu] = React.useState(false);

  const modifiable = peutConfigurer && roleModifiable(role);
  const diff = diffPermissions(role.permissions, [...choix]);
  const changements = diff.ajoutees.length + diff.retirees.length;
  const origine = permissionsDOrigine(role);
  const libelles = new Map(
    tous.flatMap((domaine) => domaine.permissions.map((p) => [p.code, p.libelle] as const)),
  );

  /** Un aperçu décrit un changement précis : toucher à la saisie le périme. */
  function retenir(suivant: ReadonlySet<Permission>): void {
    setChoix(suivant);
    setApercu(null);
    setConfirmees(new Set());
    setErreurApercu(false);
    actions.oublier();
  }

  function basculer(codes: readonly Permission[], accorder: boolean): void {
    const suivant = new Set(choix);
    for (const code of codes) {
      if (accorder) suivant.add(code);
      else suivant.delete(code);
    }
    retenir(suivant);
  }

  /** L'aperçu n'écrit rien : il ne recharge pas la matrice. */
  async function demanderLApercu(): Promise<void> {
    setErreurApercu(false);
    try {
      setApercu(
        await apiFetch<ApercuMatrice>(`/roles/${role.id}/permissions/apercu`, {
          method: 'POST',
          body: { permissions: [...choix] },
        }),
      );
    } catch {
      setErreurApercu(true);
    }
  }

  async function enregistrer(): Promise<void> {
    await actions.agir(
      () =>
        apiFetch(`/roles/${role.id}/permissions`, {
          method: 'PATCH',
          body: { permissions: [...choix], confirmerSensibles: [...confirmees] },
        }),
      t('enregistre'),
    );
  }

  async function supprimer(): Promise<void> {
    const fait = await actions.agir(
      () => apiFetch(`/roles/${role.id}`, { method: 'DELETE' }),
      t('supprime', { role: role.libelle }),
    );
    if (fait) supprime();
  }

  const message = !peutConfigurer
    ? t('lectureSeuleDroit')
    : role.code === ROLES.EMPLOYEE
      ? t('lectureSeuleEmploye')
      : t('lectureSeuleSysteme');

  return (
    <section aria-labelledby="role-titre" className="min-w-0 space-y-4">
      <header className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 id="role-titre" className="text-lg font-semibold">
              {role.libelle}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t('comptes', { comptes: role.comptesActifs })}{' '}
              {t('porteeParDefaut', { portee: t(`portee.${role.porteeParDefaut.toLowerCase()}`) })}
            </p>
          </div>

          {peutConfigurer ? (
            <div className="flex flex-wrap gap-2">
              {modifiable && origine && !diffVide(diffPermissions([...choix], origine)) ? (
                <Button variant="outline" size="sm" onClick={() => retenir(new Set(origine))}>
                  {t('retablir')}
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={dupliquer}>
                {t('dupliquer')}
              </Button>
              {!role.systeme ? (
                <ConfirmDialog
                  title={t('supprimerTitre', { role: role.libelle })}
                  description={t('supprimerDescription')}
                  confirmLabel={t('supprimer')}
                  destructive
                  onConfirm={supprimer}
                  trigger={
                    <Button variant="ghost" size="sm">
                      {t('supprimer')}
                    </Button>
                  }
                />
              ) : null}
            </div>
          ) : null}
        </div>

        {!modifiable ? (
          <p role="note" className="bg-muted/40 rounded-md px-3 py-2 text-sm">
            {message}
          </p>
        ) : null}
      </header>

      {domaines.length === 0 ? <p>{t('aucuneTrouvee')}</p> : null}

      {domaines.map((domaine) => {
        const codes = domaine.permissions.map((permission) => permission.code);
        const accordees = codes.filter((code) => choix.has(code)).length;

        return (
          <fieldset
            key={domaine.code}
            className="border-border-soft bg-card shadow-card rounded-xl border p-4"
          >
            <legend className="sr-only">{domaine.libelle}</legend>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">
                {domaine.libelle}{' '}
                <span className="text-muted-foreground text-sm font-normal">
                  {t('compte', { accordees, total: codes.length })}
                </span>
              </p>
              {modifiable ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t(accordees === codes.length ? 'toutRetirerDe' : 'toutAccorderDe', {
                    domaine: domaine.libelle,
                  })}
                  onClick={() => basculer(codes, accordees !== codes.length)}
                >
                  {t(accordees === codes.length ? 'toutRetirer' : 'toutAccorder')}
                </Button>
              ) : null}
            </div>

            <ul className="grid gap-2 sm:grid-cols-2">
              {domaine.permissions.map((permission) => (
                <li key={permission.code}>
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={choix.has(permission.code)}
                      disabled={!modifiable || actions.enCours}
                      onChange={(evenement) =>
                        basculer([permission.code], evenement.target.checked)
                      }
                    />
                    <span>
                      {permission.libelle}{' '}
                      {permission.sensible ? (
                        <span className="text-muted-foreground text-xs">{t('sensibleCourt')}</span>
                      ) : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        );
      })}

      {modifiable && changements > 0 ? (
        <div className="border-border bg-card shadow-card sticky bottom-4 max-h-[70vh] space-y-3 overflow-y-auto rounded-xl border p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-medium">{t('changements', { nombre: changements })}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={() => retenir(new Set(role.permissions))}>
                {t('annuler')}
              </Button>
              {/* `CA-5` — le bouton d'enregistrement n'existe pas avant que le
                  serveur ait dit ce que le changement fait. */}
              {apercu ? (
                <Button
                  disabled={
                    actions.enCours ||
                    apercu.verrouillerait ||
                    !apercu.aConfirmer.every((code) => confirmees.has(code))
                  }
                  onClick={() => void enregistrer()}
                >
                  {t('enregistrer')}
                </Button>
              ) : (
                <Button onClick={() => void demanderLApercu()}>{t('apercu')}</Button>
              )}
            </div>
          </div>

          {erreurApercu ? <p role="alert">{t('erreurApercu')}</p> : null}

          {apercu ? (
            <div className="space-y-2">
              <p role="status">
                {t('impact', {
                  comptes: apercu.comptesConcernes,
                  ajoutees: apercu.ajoutees.length,
                  retirees: apercu.retirees.length,
                })}
              </p>
              {apercu.verrouillerait ? <p role="alert">{t('verrouillerait')}</p> : null}

              <ul className="list-disc pl-5">
                {apercu.ajoutees.map((permission) => (
                  <li key={permission.code}>{t('ajoutee', { permission: permission.libelle })}</li>
                ))}
                {apercu.retirees.map((permission) => (
                  <li key={permission.code}>{t('retiree', { permission: permission.libelle })}</li>
                ))}
              </ul>

              {apercu.aConfirmer.length > 0 ? (
                <fieldset className="border-border space-y-1 rounded-md border p-3">
                  <legend className="px-1 font-semibold">{t('confirmation')}</legend>
                  <p role="alert">{t('avertissementSensible')}</p>
                  {apercu.aConfirmer.map((code) => (
                    <label key={code} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={confirmees.has(code)}
                        onChange={(evenement) => {
                          const suivantes = new Set(confirmees);
                          if (evenement.target.checked) suivantes.add(code);
                          else suivantes.delete(code);
                          setConfirmees(suivantes);
                        }}
                      />
                      <span>{t('jaccorde', { permission: libelles.get(code) ?? code })}</span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** Tous les rôles côte à côte, en lecture (`CA-1`). */
function TableMatrice({
  roles,
  domaines,
  ouvrir,
}: {
  roles: readonly RoleMatrice[];
  domaines: readonly DomaineMatrice[];
  ouvrir: (id: string) => void;
}): React.JSX.Element {
  const t = useTranslations('matriceRoles');

  return (
    <div className="border-border-soft bg-card shadow-card relative overflow-x-auto rounded-xl border p-4">
      <table className="w-full text-sm">
        <caption className="sr-only">{t('legende')}</caption>
        <thead>
          <tr className="border-border border-b text-left">
            <th scope="col" className="py-1">
              {t('colonnePermission')}
            </th>
            {roles.map((role) => (
              <th key={role.id} scope="col" className="px-2 py-1 whitespace-nowrap">
                <button type="button" className="underline" onClick={() => ouvrir(role.id)}>
                  {role.libelle}
                </button>
                {/* La portée vient de l'attribution : dite une fois ici. */}
                <span className="text-muted-foreground block text-xs font-normal">
                  {t(`portee.${role.porteeParDefaut.toLowerCase()}`)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        {domaines.map((domaine) => (
          <tbody key={domaine.code}>
            <tr className="bg-muted/50">
              <th scope="colgroup" colSpan={roles.length + 1} className="py-1 text-left">
                {domaine.libelle}
              </th>
            </tr>
            {domaine.permissions.map((permission) => (
              <tr key={permission.code} className="border-border border-b last:border-0">
                <th scope="row" className="py-1 text-left font-normal">
                  {permission.libelle}{' '}
                  {permission.sensible ? (
                    <span className="text-muted-foreground text-xs">{t('sensibleCourt')}</span>
                  ) : null}
                </th>
                {roles.map((role) => (
                  <td key={role.id} className="px-2 py-1 text-center">
                    <input
                      type="checkbox"
                      checked={role.permissions.includes(permission.code)}
                      disabled
                      readOnly
                      aria-label={t('case', {
                        permission: permission.libelle,
                        role: role.libelle,
                      })}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** Un rôle part toujours d'un autre : une page blanche s'oublie des droits. */
function NouveauRole({
  roles,
  depart,
  erreur,
  enCours,
  creer,
  fermer,
  termine,
}: {
  roles: readonly RoleMatrice[];
  depart: string;
  erreur: string | null;
  enCours: boolean;
  creer: (source: RoleMatrice, libelle: string) => Promise<boolean>;
  fermer: () => void;
  termine: () => void;
}): React.JSX.Element {
  const t = useTranslations('matriceRoles');
  const [nom, setNom] = React.useState('');
  const [source, setSource] = React.useState(depart);
  const [refus, setRefus] = React.useState<string | null>(null);

  async function soumettre(evenement: React.FormEvent): Promise<void> {
    evenement.preventDefault();
    const libelle = nom.trim();
    if (libelle.length < 2) {
      setRefus(t('erreurNom'));
      return;
    }
    if (roles.some((role) => cleLibelle(role.libelle) === cleLibelle(libelle))) {
      setRefus(t('refusNom'));
      return;
    }
    const origine = roles.find((role) => role.id === source);
    if (origine && (await creer(origine, libelle))) termine();
  }

  return (
    <Dialog open onOpenChange={(ouvert) => !ouvert && fermer()}>
      <DialogContent closeLabel={t('fermer')}>
        <form onSubmit={(evenement) => void soumettre(evenement)} noValidate className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t('nouveau')}</DialogTitle>
            <DialogDescription>{t('nouveauDescription')}</DialogDescription>
          </DialogHeader>

          <FormField id="role-nom" label={t('nom')} required error={refus ?? erreur ?? undefined}>
            <Input
              value={nom}
              maxLength={120}
              onChange={(evenement) => {
                setNom(evenement.target.value);
                setRefus(null);
              }}
            />
          </FormField>

          <FormField id="role-source" label={t('partirDe')} required>
            <Select value={source} onChange={(evenement) => setSource(evenement.target.value)}>
              {roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.libelle}
                </option>
              ))}
            </Select>
          </FormField>

          <DialogFooter>
            <Button variant="ghost" onClick={fermer}>
              {t('annuler')}
            </Button>
            <Button type="submit" disabled={enCours}>
              {t('creer')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Traduit un refus du serveur en phrase française (`HRP-007`).
 *
 * La **règle** décide, pas le message : celui-ci part aux journaux, et la
 * phrase se construit ici depuis le code — c'est ce qui permet au refus de
 * dire « dupliquez ce rôle » plutôt que « conflit ».
 */
function traduire(
  cause: unknown,
  tErreurs: (cle: string) => string,
  t: (cle: string) => string,
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const regle = cause.details?.[0]?.rule;
  if (regle === 'role-systeme') return t('refusSysteme');
  if (regle === 'dernier-configurateur') return t('refusVerrouillage');
  if (regle === 'sensibles-non-confirmees') return t('refusConfirmation');
  if (regle === 'role-attribue') return t('refusAttribue');
  if (regle === 'code-deja-pris') return t('refusCode');
  if (regle === REFUS_NOM_DE_ROLE) return t('refusNom');
  return tErreurs(cause.code);
}
