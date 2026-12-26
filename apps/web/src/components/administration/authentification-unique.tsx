'use client';

import {
  REFUS_CONFIGURATION_SSO,
  type CompteSecoursVue,
  type ConfigurationSsoInput,
  type ConfigurationSsoVue,
  type ProtocoleSso,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useListe, useRessource, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';

/**
 * Authentification unique — écran de configuration (`HRP-133`).
 *
 * **Le secret du client n'est jamais relu** : l'écran dit seulement qu'il
 * existe, et un champ laissé vide conserve celui qui est enregistré.
 *
 * **`CA-4` se dit avant d'être opposé** : les comptes de secours proposés
 * sont ceux que le serveur juge utilisables — actifs, détenteurs du droit
 * de couper le SSO, pourvus d'un mot de passe —, et le refus du serveur
 * nomme le compte et le motif s'il a changé entre-temps (`HRP-069`).
 *
 * **`CA-5` est un bouton à part** : couper le SSO un jour de panne ne doit
 * pas demander de ressaisir la configuration.
 */
export function AuthentificationUniqueEcran(): React.JSX.Element {
  const t = useTranslations('authentificationUnique');
  const [version, setVersion] = React.useState(0);
  const lue = useRessource<ConfigurationSsoVue>('/administration/sso', version);
  const recharger = (): void => setVersion((v) => v + 1);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('explication')}</p>
      </div>
      {lue.erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {t('chargementEchoue')}
        </p>
      ) : !lue.valeur ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('chargement')}
        </p>
      ) : (
        // La clé remonte le formulaire après chaque enregistrement : l'état
        // naît de la réponse du serveur, pas d'un effet qui écraserait la
        // frappe en cours (`HRP-039`).
        <Contenu key={version} vue={lue.valeur} recharger={recharger} />
      )}
    </div>
  );
}

interface Saisie {
  protocole: ProtocoleSso;
  emetteur: string;
  clientId: string;
  clientSecret: string;
  pointAutorisation: string;
  pointJeton: string;
  pointCles: string;
  pointConnexion: string;
  certificat: string;
  attributEmail: string;
  domaines: string;
  approvisionnement: boolean;
  comptesSecours: readonly string[];
  active: boolean;
}

function saisieDepuis(vue: ConfigurationSsoVue): Saisie {
  if (!vue.configuree) {
    return {
      protocole: 'OIDC',
      emetteur: '',
      clientId: '',
      clientSecret: '',
      pointAutorisation: '',
      pointJeton: '',
      pointCles: '',
      pointConnexion: '',
      certificat: '',
      attributEmail: '',
      domaines: '',
      approvisionnement: false,
      comptesSecours: [],
      active: false,
    };
  }
  return {
    protocole: vue.protocole,
    emetteur: vue.emetteur,
    clientId: vue.clientId ?? '',
    clientSecret: '',
    pointAutorisation: vue.pointAutorisation ?? '',
    pointJeton: vue.pointJeton ?? '',
    pointCles: vue.pointCles ?? '',
    pointConnexion: vue.pointConnexion ?? '',
    // Le certificat n'est pas relu en clair : on le ressaisit pour le changer.
    certificat: '',
    attributEmail: vue.attributEmail ?? '',
    domaines: vue.domaines.join(', '),
    approvisionnement: vue.approvisionnement,
    comptesSecours: vue.comptesSecours.map((c) => c.userId),
    active: vue.active,
  };
}

function Contenu({
  vue,
  recharger,
}: {
  vue: ConfigurationSsoVue;
  recharger: () => void;
}): React.JSX.Element {
  const t = useTranslations('authentificationUnique');
  const [saisie, setSaisie] = React.useState<Saisie>(() => saisieDepuis(vue));
  const [refus, setRefus] = React.useState<readonly string[]>([]);
  const [enCours, setEnCours] = React.useState(false);
  const candidats = useListe<CompteSecoursVue>(
    vue.modifiable ? '/administration/sso/secours' : null,
    0,
  );
  const changer = (modification: Partial<Saisie>): void =>
    setSaisie((s) => ({ ...s, ...modification }));

  // Les comptes déjà désignés restent visibles, même devenus inutilisables :
  // c'est leur motif qu'il faut lire.
  const comptes = new Map<string, CompteSecoursVue>();
  for (const c of candidats.items) comptes.set(c.userId, c);
  if (vue.configuree) for (const c of vue.comptesSecours) comptes.set(c.userId, c);

  const enregistrer = async (): Promise<void> => {
    setRefus([]);
    setEnCours(true);
    try {
      await apiFetch('/administration/sso', { method: 'PUT', body: corpsDe(saisie) });
      recharger();
    } catch (cause: unknown) {
      setRefus(messagesDeRefus(cause, t));
    } finally {
      setEnCours(false);
    }
  };

  const couper = async (): Promise<void> => {
    setRefus([]);
    try {
      await apiFetch('/administration/sso/activation', { method: 'POST', body: { active: false } });
      recharger();
    } catch (cause: unknown) {
      setRefus(messagesDeRefus(cause, t));
    }
  };

  const certificatRequis = !(vue.configuree && vue.certificat !== null);

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="sso-plateforme"
        className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
      >
        <h2 id="sso-plateforme" className="text-base font-semibold">
          {t('plateforme.titre')}
        </h2>
        <p className="text-muted-foreground text-xs">{t('plateforme.explication')}</p>
        <dl className="grid gap-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
          <dt className="font-medium">{t('plateforme.redirectUri')}</dt>
          <dd className="font-mono text-xs break-all">{vue.plateforme.redirectUri}</dd>
          <dt className="font-medium">{t('plateforme.entityId')}</dt>
          <dd className="font-mono text-xs break-all">{vue.plateforme.entityId}</dd>
          <dt className="font-medium">{t('plateforme.acsUrl')}</dt>
          <dd className="font-mono text-xs break-all">{vue.plateforme.acsUrl}</dd>
        </dl>
      </section>

      {vue.configuree ? (
        <section aria-label={t('etat.titre')} className="space-y-2">
          {/* L'état est un mot, pas une couleur (`HRP-054`). */}
          <p className="text-sm font-medium">
            {vue.active
              ? t('etat.active', { date: vue.activeLe ? formatDate(vue.activeLe) : '' })
              : t('etat.inactive')}
          </p>
          {vue.avertissements.map((a) => (
            <p key={a} role="alert" className="bg-warning-surface rounded-md p-2 text-sm">
              {t(`avertissements.${a.toLowerCase()}`)}
            </p>
          ))}
          {vue.active && vue.modifiable ? (
            <Button type="button" variant="outline" onClick={() => void couper()}>
              {t('couper')}
            </Button>
          ) : null}
        </section>
      ) : null}

      <fieldset disabled={!vue.modifiable || enCours} className="space-y-4">
        <legend className="sr-only">{t('titre')}</legend>
        {!vue.modifiable ? (
          <p className="text-muted-foreground text-sm">{t('lectureSeule')}</p>
        ) : null}

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{t('protocole')}</legend>
          <div className="flex gap-4">
            {(['OIDC', 'SAML'] as const).map((p) => (
              <label key={p} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="sso-protocole"
                  checked={saisie.protocole === p}
                  onChange={() => changer({ protocole: p })}
                />
                {t(`protocoles.${p.toLowerCase()}`)}
              </label>
            ))}
          </div>
        </fieldset>

        <Champ
          id="sso-emetteur"
          label={t(`champs.emetteur${saisie.protocole}`)}
          valeur={saisie.emetteur}
          changer={(v) => changer({ emetteur: v })}
        />

        {saisie.protocole === 'OIDC' ? (
          <>
            <Champ
              id="sso-client"
              label={t('champs.clientId')}
              valeur={saisie.clientId}
              changer={(v) => changer({ clientId: v })}
            />
            <FormField
              id="sso-secret"
              label={t('champs.clientSecret')}
              hint={vue.configuree && vue.secretEnregistre ? t('champs.secretConserve') : undefined}
            >
              <Input
                type="password"
                autoComplete="off"
                value={saisie.clientSecret}
                onChange={(e) => changer({ clientSecret: e.target.value })}
              />
            </FormField>
            <Champ
              id="sso-autorisation"
              label={t('champs.pointAutorisation')}
              valeur={saisie.pointAutorisation}
              changer={(v) => changer({ pointAutorisation: v })}
            />
            <Champ
              id="sso-jeton"
              label={t('champs.pointJeton')}
              valeur={saisie.pointJeton}
              changer={(v) => changer({ pointJeton: v })}
            />
            <Champ
              id="sso-cles"
              label={t('champs.pointCles')}
              valeur={saisie.pointCles}
              changer={(v) => changer({ pointCles: v })}
            />
          </>
        ) : (
          <>
            <Champ
              id="sso-connexion"
              label={t('champs.pointConnexion')}
              valeur={saisie.pointConnexion}
              changer={(v) => changer({ pointConnexion: v })}
            />
            {vue.configuree && vue.certificat ? (
              <p className="text-sm">
                {t('champs.certificatActuel', {
                  sujet: vue.certificat.sujet,
                  date: formatDate(vue.certificat.expireLe),
                })}
              </p>
            ) : null}
            <FormField
              id="sso-certificat"
              label={t('champs.certificat')}
              hint={certificatRequis ? undefined : t('champs.certificatConserve')}
            >
              <Textarea
                className="min-h-24 font-mono"
                value={saisie.certificat}
                onChange={(e) => changer({ certificat: e.target.value })}
              />
            </FormField>
            <Champ
              id="sso-attribut"
              label={t('champs.attributEmail')}
              hint={t('champs.attributEmailAide')}
              valeur={saisie.attributEmail}
              changer={(v) => changer({ attributEmail: v })}
            />
          </>
        )}

        <Champ
          id="sso-domaines"
          label={t('champs.domaines')}
          hint={t('champs.domainesAide')}
          valeur={saisie.domaines}
          changer={(v) => changer({ domaines: v })}
        />

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={saisie.approvisionnement}
            onChange={(e) => changer({ approvisionnement: e.target.checked })}
          />
          <span>
            {t('champs.approvisionnement')}
            <span className="text-muted-foreground block text-xs">
              {t('champs.approvisionnementAide')}
            </span>
          </span>
        </label>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{t('secours.titre')}</legend>
          <p className="text-muted-foreground text-xs">{t('secours.explication')}</p>
          {comptes.size === 0 && !candidats.chargement ? (
            <p className="text-sm">{t('secours.aucun')}</p>
          ) : null}
          {[...comptes.values()].map((c) => (
            <label key={c.userId} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={saisie.comptesSecours.includes(c.userId)}
                onChange={() =>
                  changer({
                    comptesSecours: saisie.comptesSecours.includes(c.userId)
                      ? saisie.comptesSecours.filter((u) => u !== c.userId)
                      : [...saisie.comptesSecours, c.userId],
                  })
                }
              />
              {c.motif === null
                ? c.email
                : t('secours.ineligible', {
                    email: c.email,
                    motif: t(`secours.motifs.${c.motif.toLowerCase()}`),
                  })}
            </label>
          ))}
        </fieldset>

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={saisie.active}
            onChange={(e) => changer({ active: e.target.checked })}
          />
          <span>
            {t('champs.active')}
            <span className="text-muted-foreground block text-xs">{t('champs.activeAide')}</span>
          </span>
        </label>

        {refus.length > 0 ? (
          <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
            {refus.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        ) : null}

        {vue.modifiable ? (
          <Button type="button" onClick={() => void enregistrer()}>
            {t('enregistrer')}
          </Button>
        ) : null}
      </fieldset>
    </div>
  );
}

function Champ({
  id,
  label,
  hint,
  valeur,
  changer,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
  valeur: string;
  changer: (valeur: string) => void;
}): React.JSX.Element {
  return (
    <FormField id={id} label={label} hint={hint}>
      <Input value={valeur} onChange={(e) => changer(e.target.value)} />
    </FormField>
  );
}

/**
 * Le corps envoyé — **en entier** (`HRP-024`). Le secret et le certificat
 * n'y figurent que s'ils ont été saisis : absents, le serveur garde ceux
 * qu'il a.
 */
function corpsDe(saisie: Saisie): ConfigurationSsoInput {
  const commun = {
    domaines: saisie.domaines
      .split(/[\s,;]+/)
      .map((d) => d.trim().toLowerCase())
      .filter((d) => d !== ''),
    approvisionnement: saisie.approvisionnement,
    comptesSecours: [...saisie.comptesSecours],
    active: saisie.active,
  };
  if (saisie.protocole === 'OIDC') {
    return {
      protocole: 'OIDC',
      emetteur: saisie.emetteur,
      clientId: saisie.clientId,
      ...(saisie.clientSecret !== '' ? { clientSecret: saisie.clientSecret } : {}),
      pointAutorisation: saisie.pointAutorisation,
      pointJeton: saisie.pointJeton,
      pointCles: saisie.pointCles,
      ...commun,
    };
  }
  return {
    protocole: 'SAML',
    emetteur: saisie.emetteur,
    pointConnexion: saisie.pointConnexion,
    ...(saisie.certificat.trim() !== '' ? { certificat: saisie.certificat } : {}),
    attributEmail: saisie.attributEmail.trim() === '' ? null : saisie.attributEmail.trim(),
    ...commun,
  };
}

const CLES_REFUS: Readonly<Record<string, string>> = {
  [REFUS_CONFIGURATION_SSO.SECOURS_REQUIS]: 'refus.secoursRequis',
  [REFUS_CONFIGURATION_SSO.SECOURS_INELIGIBLE]: 'refus.secoursIneligible',
  [REFUS_CONFIGURATION_SSO.SECRET_REQUIS]: 'refus.secretRequis',
  [REFUS_CONFIGURATION_SSO.CERTIFICAT_INVALIDE]: 'refus.certificatInvalide',
  [REFUS_CONFIGURATION_SSO.CERTIFICAT_REQUIS]: 'refus.certificatRequis',
  [REFUS_CONFIGURATION_SSO.NON_CONFIGURE]: 'refus.nonConfigure',
  'url-fournisseur': 'refus.urlFournisseur',
  'domaine-messagerie': 'refus.domaine',
  'domaines-en-double': 'refus.domainesEnDouble',
};

function messagesDeRefus(cause: unknown, t: Traduire): string[] {
  if (!(cause instanceof ApiError)) return [t('refus.reseau')];
  const details = cause.details ?? [];
  if (details.length === 0) return [t('refus.inattendu')];
  const messages = details.map((d) => {
    const cle = CLES_REFUS[d.rule];
    return cle ? t(cle) : t('refus.champ', { champ: d.field });
  });
  return [...new Set(messages)];
}
