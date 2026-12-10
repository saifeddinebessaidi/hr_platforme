'use client';

import {
  PERMISSIONS,
  type ApercuMatrice,
  type MatriceRoles,
  type Permission,
  type RoleMatrice,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useActionsAvec, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';

/**
 * Écran `CFG-ROL-001` — matrice rôles et permissions éditable (`HRP-098`,
 * `EXI-CFG-02`).
 *
 * Six décisions le portent.
 *
 * **La matrice se lit en entier et s'édite colonne par colonne.** `CA-1`
 * demande de voir les rôles en colonnes et les permissions en lignes, et
 * c'est ce qu'on voit ; mais l'écriture porte sur **un** rôle, parce que
 * l'endpoint écrit le jeu complet d'un rôle dans une transaction
 * (`HRP-024`). Un enregistrement couvrant cinq colonnes aurait été cinq
 * écritures qu'aucune transaction ne réunit — et une matrice à moitié
 * appliquée est exactement ce qu'on ne peut pas rattraper à l'œil.
 *
 * **La lecture seule a deux causes et un seul rendu** (`HRP-077`,
 * `HRP-082`) : un rôle système, ou le droit de configurer qui manque. Seul
 * le **message** diffère — l'un propose de dupliquer, l'autre ne propose
 * rien, dire qu'une porte existe quand on ne peut pas l'ouvrir n'aidant
 * personne.
 *
 * **Rien ne s'enregistre sans aperçu** (`HRP-057`, même engagement) : le
 * bouton d'enregistrement n'existe pas avant que le serveur ait dit combien
 * de comptes sont concernés et ce qui change. Un aperçu qu'on peut sauter
 * n'est pas un aperçu.
 *
 * **La confirmation nomme chaque permission sensible** (`CA-3`) : une case
 * « je confirme » unique se coche sans lire (`HRP-079`), et le serveur
 * exige de toute façon les codes — l'écran ne peut donc pas tricher.
 *
 * **L'avertissement de verrouillage vient du serveur** et non d'une règle
 * rejouée ici : une règle écrite deux fois est une règle qui finira par ne
 * plus dire la même chose (`HRP-070`).
 *
 * **La portée est dite une fois par colonne, pas dans chaque cellule.** Elle
 * est portée par l'**attribution** et non par le couple rôle × permission
 * (`HRP-016`) ; la répéter deux cents fois aurait laissé croire qu'elle s'y
 * règle.
 */
export function MatriceRolesEcran(): React.JSX.Element {
  const t = useTranslations('matriceRoles');
  const tErreurs = useTranslations('erreurs');
  const droits = usePermissions();
  const peutConfigurer = droits.has(PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const matrice = useRessource<MatriceRoles>('/roles/matrice', version);

  const [roleEdite, setRoleEdite] = React.useState<string | null>(null);
  const [choix, setChoix] = React.useState<ReadonlySet<Permission>>(new Set());
  const [apercu, setApercu] = React.useState<ApercuMatrice | null>(null);
  const [confirmees, setConfirmees] = React.useState<ReadonlySet<Permission>>(new Set());
  const [recherche, setRecherche] = React.useState('');

  const actions = useActionsAvec(
    () => setVersion((precedente) => precedente + 1),
    (cause) => traduire(cause, tErreurs, t),
  );

  const roles = matrice.valeur?.roles ?? [];
  const role = roles.find((colonne) => colonne.id === roleEdite) ?? null;

  /** Ouvrir une colonne repart de ce qui est en base, jamais d'un état gardé. */
  function editer(colonne: RoleMatrice): void {
    setRoleEdite(colonne.id);
    setChoix(new Set(colonne.permissions));
    setApercu(null);
    setConfirmees(new Set());
    actions.oublier();
  }

  function basculer(code: Permission): void {
    const suivant = new Set(choix);
    if (suivant.has(code)) suivant.delete(code);
    else suivant.add(code);
    setChoix(suivant);
    // Un aperçu décrit un changement précis : toucher à la grille le périme.
    setApercu(null);
    setConfirmees(new Set());
  }

  async function demanderLApercu(): Promise<void> {
    if (!role) return;
    await actions.agir(async () => {
      const resultat = await apiFetch<ApercuMatrice>(`/roles/${role.id}/permissions/apercu`, {
        method: 'POST',
        body: JSON.stringify({ permissions: [...choix] }),
      });
      setApercu(resultat);
    }, t('apercuPret'));
  }

  async function enregistrer(): Promise<void> {
    if (!role) return;
    const fait = await actions.agir(
      () =>
        apiFetch(`/roles/${role.id}/permissions`, {
          method: 'PATCH',
          body: JSON.stringify({ permissions: [...choix], confirmerSensibles: [...confirmees] }),
        }),
      t('enregistre'),
    );
    if (fait) {
      setApercu(null);
      setConfirmees(new Set());
    }
  }

  async function dupliquer(source: RoleMatrice): Promise<void> {
    await actions.agir(
      () =>
        apiFetch(`/roles/${source.id}/dupliquer`, {
          method: 'POST',
          body: JSON.stringify({
            code: `${source.code}_copie`,
            libelle: t('copieDe', { role: source.libelle }),
          }),
        }),
      t('duplique'),
    );
    setRoleEdite(null);
  }

  const terme = recherche.trim().toLowerCase();
  const domaines = (matrice.valeur?.domaines ?? [])
    .map((domaine) => ({
      ...domaine,
      permissions: domaine.permissions.filter(
        (permission) =>
          terme === '' ||
          permission.libelle.toLowerCase().includes(terme) ||
          permission.code.includes(terme),
      ),
    }))
    .filter((domaine) => domaine.permissions.length > 0);

  const attendues = apercu?.aConfirmer ?? [];
  const toutConfirme = attendues.every((code) => confirmees.has(code));

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">{t('titre')}</h1>

      <div className="space-y-1">
        <label className="text-sm font-semibold" htmlFor="matrice-recherche">
          {t('recherche')}
        </label>
        <input
          id="matrice-recherche"
          type="search"
          className="border-input bg-background h-9 w-full max-w-sm rounded-md border px-3 text-sm"
          value={recherche}
          onChange={(evenement) => setRecherche(evenement.target.value)}
        />
      </div>

      {matrice.chargement ? <p role="status">{t('chargement')}</p> : null}
      {matrice.erreur ? <p role="alert">{tErreurs(matrice.erreur)}</p> : null}
      {actions.erreur ? <p role="alert">{actions.erreur}</p> : null}
      {actions.succes ? <p role="status">{actions.succes}</p> : null}

      {role ? (
        <Colonne
          role={role}
          peutConfigurer={peutConfigurer}
          apercu={apercu}
          confirmees={confirmees}
          toutConfirme={toutConfirme}
          enCours={actions.enCours}
          basculerConfirmation={(code) => {
            const suivant = new Set(confirmees);
            if (suivant.has(code)) suivant.delete(code);
            else suivant.add(code);
            setConfirmees(suivant);
          }}
          demanderLApercu={() => void demanderLApercu()}
          enregistrer={() => void enregistrer()}
          dupliquer={() => void dupliquer(role)}
          fermer={() => setRoleEdite(null)}
        />
      ) : null}

      {matrice.valeur ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{t('legende')}</caption>
            <thead>
              <tr className="border-border border-b text-left">
                <th scope="col" className="py-1">
                  {t('colonnePermission')}
                </th>
                {roles.map((colonne) => (
                  <th key={colonne.id} scope="col" className="px-2 py-1 whitespace-nowrap">
                    <span className="block">{colonne.libelle}</span>
                    {/* La portée vient de l'attribution : dite une fois ici. */}
                    <span className="text-muted-foreground block text-xs font-normal">
                      {/* Les clés de traduction sont en minuscules, comme
                          toutes les autres (`messages.test.ts`). */}
                      {t(`portee.${colonne.porteeParDefaut.toLowerCase()}`)}
                    </span>
                    {peutConfigurer ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => editer(colonne)}
                      >
                        {colonne.systeme ? t('voir') : t('editer')}
                      </Button>
                    ) : null}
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
                      {permission.libelle}
                      {permission.sensible ? (
                        <span className="text-muted-foreground ml-1 text-xs">
                          {t('sensibleCourt')}
                        </span>
                      ) : null}
                    </th>
                    {roles.map((colonne) => {
                      const edite = colonne.id === roleEdite;
                      const accordee = edite
                        ? choix.has(permission.code)
                        : colonne.permissions.includes(permission.code);
                      const modifiable = edite && peutConfigurer && !colonne.systeme;

                      return (
                        <td key={colonne.id} className="px-2 py-1 text-center">
                          <input
                            type="checkbox"
                            checked={accordee}
                            disabled={!modifiable}
                            aria-label={t('case', {
                              permission: permission.libelle,
                              role: colonne.libelle,
                            })}
                            onChange={() => basculer(permission.code)}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Le panneau d'édition d'une colonne : lecture seule motivée, aperçu,
 * confirmation, enregistrement.
 */
function Colonne({
  role,
  peutConfigurer,
  apercu,
  confirmees,
  toutConfirme,
  enCours,
  basculerConfirmation,
  demanderLApercu,
  enregistrer,
  dupliquer,
  fermer,
}: {
  role: RoleMatrice;
  peutConfigurer: boolean;
  apercu: ApercuMatrice | null;
  confirmees: ReadonlySet<Permission>;
  toutConfirme: boolean;
  enCours: boolean;
  basculerConfirmation: (code: Permission) => void;
  demanderLApercu: () => void;
  enregistrer: () => void;
  dupliquer: () => void;
  fermer: () => void;
}): React.JSX.Element {
  const t = useTranslations('matriceRoles');
  const figee = role.systeme || !peutConfigurer;

  return (
    <section
      aria-labelledby="matrice-colonne-titre"
      className="border-border bg-card space-y-3 rounded-lg border p-4"
    >
      <h2 id="matrice-colonne-titre" className="text-base font-semibold">
        {t('edition', { role: role.libelle })}
      </h2>

      {/* `CA-2` — le refus dit quoi faire à la place. */}
      {figee ? <p>{role.systeme ? t('lectureSeuleSysteme') : t('lectureSeuleDroit')}</p> : null}

      {role.systeme && peutConfigurer ? (
        <Button type="button" disabled={enCours} onClick={dupliquer}>
          {t('dupliquer')}
        </Button>
      ) : null}

      {!figee ? (
        <>
          <p className="text-muted-foreground text-sm">
            {t('comptes', { comptes: role.comptesActifs })}
          </p>

          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={enCours} onClick={demanderLApercu}>
              {t('apercu')}
            </Button>
            {/* `CA-5` — rien ne s'enregistre sans aperçu : le bouton n'existe
                pas avant que le serveur ait dit ce que le changement fait. */}
            {apercu ? (
              <Button type="button" disabled={enCours || !toutConfirme} onClick={enregistrer}>
                {t('enregistrer')}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}

      {apercu ? (
        <div className="space-y-2 text-sm">
          <p>
            {t('impact', {
              comptes: apercu.comptesConcernes,
              ajoutees: apercu.ajoutees.length,
              retirees: apercu.retirees.length,
            })}
          </p>

          {apercu.verrouillerait ? <p role="alert">{t('verrouillerait')}</p> : null}

          {apercu.ajoutees.length > 0 ? (
            <ul className="list-disc pl-5">
              {apercu.ajoutees.map((permission) => (
                <li key={permission.code}>{t('ajoutee', { permission: permission.libelle })}</li>
              ))}
            </ul>
          ) : null}

          {apercu.retirees.length > 0 ? (
            <ul className="list-disc pl-5">
              {apercu.retirees.map((permission) => (
                <li key={permission.code}>{t('retiree', { permission: permission.libelle })}</li>
              ))}
            </ul>
          ) : null}

          {apercu.aConfirmer.length > 0 ? (
            <fieldset className="border-border space-y-1 rounded-md border p-3">
              <legend className="text-sm font-semibold">{t('confirmation')}</legend>
              <p role="alert">{t('avertissementSensible')}</p>
              {apercu.aConfirmer.map((code) => (
                <label key={code} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={confirmees.has(code)}
                    onChange={() => basculerConfirmation(code)}
                  />
                  <span>{t('jaccorde', { permission: code })}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
        </div>
      ) : null}

      <Button type="button" variant="ghost" onClick={fermer}>
        {t('fermer')}
      </Button>
    </section>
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
  return tErreurs(cause.code);
}
