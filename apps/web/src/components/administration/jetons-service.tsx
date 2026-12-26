'use client';

import {
  PERIMETRES_JETON_SERVICE,
  REFUS_PAIE,
  decalerDeJours,
  type CreerJetonServiceInput,
  type JetonServiceCree,
  type JetonServiceVue,
  type PerimetreJetonService,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { useListe, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { API_BASE_URL, API_PREFIX, ApiError, apiFetch } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';

/** Durée proposée par défaut : un trimestre, renouvelé à la main. */
const DUREE_PAR_DEFAUT_JOURS = 90;

/**
 * Jetons de service — `HRP-134`, `CA-2`.
 *
 * La valeur d'un jeton **n'apparaît qu'une fois**, dans la réponse de sa
 * création : l'écran la garde en mémoire le temps de la copier et ne la
 * relit jamais, le serveur n'en ayant que l'empreinte. Révoquer est un geste
 * confirmé, et il n'existe pas de « réactiver » — rouvrir, c'est émettre.
 */
export function JetonsServiceEcran(): React.JSX.Element {
  const t = useTranslations('jetonsService');
  const [version, setVersion] = React.useState(0);
  const [cree, setCree] = React.useState<JetonServiceCree | null>(null);
  const liste = useListe<JetonServiceVue>('/administration/jetons-service', version);
  const recharger = (): void => setVersion((v) => v + 1);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('explication')}</p>
      </div>

      <Usage t={t} />

      {cree ? <ValeurUnique cree={cree} fermer={() => setCree(null)} t={t} /> : null}

      <Creation
        t={t}
        cree={(resultat) => {
          setCree(resultat);
          recharger();
        }}
      />

      <section aria-labelledby="jetons-liste" className="space-y-2">
        <h2 id="jetons-liste" className="text-base font-semibold">
          {t('liste.titre')}
        </h2>
        {liste.erreur ? (
          <p role="alert" className="text-destructive text-sm">
            {t('liste.chargementEchoue')}
          </p>
        ) : liste.chargement ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t('liste.chargement')}
          </p>
        ) : liste.items.length === 0 ? (
          <p className="text-sm">{t('liste.aucun')}</p>
        ) : (
          <ul className="border-border-soft bg-card shadow-card divide-border divide-y rounded-xl border">
            {liste.items.map((jeton) => (
              <LigneJeton key={jeton.id} jeton={jeton} t={t} revoque={recharger} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Usage({ t }: { t: Traduire }): React.JSX.Element {
  const base = `${API_BASE_URL}/${API_PREFIX}/service/paie`;
  return (
    <section
      aria-labelledby="jetons-usage"
      className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
    >
      <h2 id="jetons-usage" className="text-base font-semibold">
        {t('usage.titre')}
      </h2>
      <p className="text-sm">{t('usage.explication')}</p>
      <dl className="grid gap-1 text-sm sm:grid-cols-[max-content_1fr] sm:gap-x-4">
        <dt className="text-muted-foreground">{t('usage.entete')}</dt>
        <dd>
          <code className="break-all">{t('usage.enteteValeur')}</code>
        </dd>
        <dt className="text-muted-foreground">{t('usage.elements')}</dt>
        <dd>
          <code className="break-all">{t('usage.exempleElements', { base })}</code>
        </dd>
        <dt className="text-muted-foreground">{t('usage.employe')}</dt>
        <dd>
          <code className="break-all">{t('usage.exempleEmploye', { base })}</code>
        </dd>
        <dt className="text-muted-foreground">{t('usage.flux')}</dt>
        <dd>
          <code className="break-all">{t('usage.exempleFlux', { base })}</code>
        </dd>
      </dl>
      <p className="text-muted-foreground text-xs">{t('usage.corrections')}</p>
    </section>
  );
}

/** `CA-2` — la valeur, une seule fois, avec ce qu'il faut savoir pour ne pas la perdre. */
function ValeurUnique({
  cree,
  fermer,
  t,
}: {
  cree: JetonServiceCree;
  fermer: () => void;
  t: Traduire;
}): React.JSX.Element {
  const [copie, setCopie] = React.useState(false);
  const copier = (): void => {
    void navigator.clipboard?.writeText(cree.valeur).then(() => setCopie(true));
  };

  return (
    <section
      role="alert"
      aria-labelledby="jeton-valeur"
      className="space-y-2 rounded-md border border-amber-500 p-4"
    >
      <h2 id="jeton-valeur" className="text-base font-semibold">
        {t('valeur.titre', { nom: cree.jeton.nom })}
      </h2>
      <p className="text-sm">{t('valeur.avertissement')}</p>
      <code className="bg-muted block rounded p-2 text-sm break-all">{cree.valeur}</code>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={copier}>
          {copie ? t('valeur.copiee') : t('valeur.copier')}
        </Button>
        <Button type="button" onClick={fermer}>
          {t('valeur.fermer')}
        </Button>
      </div>
    </section>
  );
}

function Creation({
  t,
  cree,
}: {
  t: Traduire;
  cree: (resultat: JetonServiceCree) => void;
}): React.JSX.Element {
  const aujourdHui = new Date().toISOString().slice(0, 10);
  const [nom, setNom] = React.useState('');
  const [expireLe, setExpireLe] = React.useState(
    decalerDeJours(aujourdHui, DUREE_PAR_DEFAUT_JOURS),
  );
  const [perimetres, setPerimetres] = React.useState<PerimetreJetonService[]>([
    ...PERIMETRES_JETON_SERVICE,
  ]);
  const [erreurs, setErreurs] = React.useState<string[]>([]);
  const [envoi, setEnvoi] = React.useState(false);

  const soumettre = async (evenement: React.FormEvent): Promise<void> => {
    evenement.preventDefault();
    setEnvoi(true);
    setErreurs([]);
    try {
      const corps: CreerJetonServiceInput = { nom, perimetres, expireLe };
      const resultat = await apiFetch<JetonServiceCree>('/administration/jetons-service', {
        method: 'POST',
        body: corps,
      });
      setNom('');
      cree(resultat);
    } catch (cause) {
      setErreurs(messagesDeRefus(cause, t));
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <form
      aria-labelledby="jeton-creation"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
      onSubmit={(e) => void soumettre(e)}
    >
      <h2 id="jeton-creation" className="text-base font-semibold">
        {t('creation.titre')}
      </h2>
      <FormField required id="jeton-nom" label={t('creation.nom')} hint={t('creation.nomAide')}>
        <Input
          id="jeton-nom"
          value={nom}
          maxLength={100}
          required
          onChange={(e) => setNom(e.target.value)}
        />
      </FormField>
      <FormField
        required
        id="jeton-expiration"
        label={t('creation.expireLe')}
        hint={t('creation.expireLeAide')}
      >
        <Input
          id="jeton-expiration"
          type="date"
          value={expireLe}
          min={decalerDeJours(aujourdHui, 1)}
          required
          onChange={(e) => setExpireLe(e.target.value)}
        />
      </FormField>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('creation.perimetres')}</legend>
        {PERIMETRES_JETON_SERVICE.map((perimetre) => (
          <label key={perimetre} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={perimetres.includes(perimetre)}
              onChange={(e) =>
                setPerimetres((avant) =>
                  e.target.checked ? [...avant, perimetre] : avant.filter((p) => p !== perimetre),
                )
              }
            />
            {t(`perimetres.${perimetre.replace('.', '_')}`)}
          </label>
        ))}
        <p className="text-muted-foreground text-xs">{t('creation.perimetresAide')}</p>
      </fieldset>
      {erreurs.length > 0 ? (
        <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
          {erreurs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
      <Button type="submit" disabled={envoi || nom.trim() === '' || perimetres.length === 0}>
        {t('creation.emettre')}
      </Button>
    </form>
  );
}

function LigneJeton({
  jeton,
  t,
  revoque,
}: {
  jeton: JetonServiceVue;
  t: Traduire;
  revoque: () => void;
}): React.JSX.Element {
  const [erreur, setErreur] = React.useState<string | null>(null);

  const revoquer = async (): Promise<void> => {
    try {
      await apiFetch(`/administration/jetons-service/${jeton.id}/revoquer`, { method: 'POST' });
      revoque();
    } catch (cause) {
      setErreur(messagesDeRefus(cause, t)[0] ?? t('refus.inattendu'));
    }
  };

  return (
    <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="space-y-1 text-sm">
        <p className="font-medium">
          {jeton.nom}
          {' · '}
          <code>{jeton.indice}</code>
        </p>
        <p>{t(`etats.${jeton.etat.toLowerCase()}`)}</p>
        <p className="text-muted-foreground">
          {t('liste.details', {
            perimetres: jeton.perimetres
              .map((p) => t(`perimetres.${p.replace('.', '_')}`))
              .join(', '),
            expireLe: formatDate(jeton.expireLe),
            creeLe: formatDate(jeton.creeLe),
            creePar: jeton.creePar ?? t('liste.inconnu'),
          })}
        </p>
        <p className="text-muted-foreground">
          {jeton.derniereUtilisation
            ? t('liste.utilise', { date: formatDateTime(jeton.derniereUtilisation) })
            : t('liste.jamaisUtilise')}
        </p>
        {jeton.revoqueLe ? (
          <p className="text-muted-foreground">
            {t('liste.revoque', {
              date: formatDateTime(jeton.revoqueLe),
              par: jeton.revoquePar ?? t('liste.inconnu'),
            })}
          </p>
        ) : null}
        {erreur ? (
          <p role="alert" className="text-destructive">
            {erreur}
          </p>
        ) : null}
      </div>
      {jeton.etat === 'ACTIF' ? (
        <ConfirmDialog
          title={t('revocation.titre', { nom: jeton.nom })}
          description={t('revocation.description')}
          confirmLabel={t('revocation.confirmer')}
          destructive
          onConfirm={revoquer}
          trigger={
            <Button type="button" variant="outline">
              {t('revocation.bouton')}
            </Button>
          }
        />
      ) : null}
    </li>
  );
}

const CLES_REFUS: Record<string, string> = {
  [REFUS_PAIE.EXPIRATION_HORS_BORNES]: 'refus.expiration',
  [REFUS_PAIE.TROP_DE_JETONS]: 'refus.tropDeJetons',
  [REFUS_PAIE.DEJA_REVOQUE]: 'refus.dejaRevoque',
};

function messagesDeRefus(cause: unknown, t: Traduire): string[] {
  if (!(cause instanceof ApiError)) return [t('refus.reseau')];
  const details = cause.details ?? [];
  if (details.length === 0) return [t('refus.inattendu')];
  return details.map((d) => {
    const cle = CLES_REFUS[d.rule];
    if (cle === undefined) return t('refus.champ', { champ: d.field });
    const params: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(d.params ?? {})) {
      params[k] =
        typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(v) ? formatDate(v) : String(v);
    }
    return t(cle, params);
  });
}
