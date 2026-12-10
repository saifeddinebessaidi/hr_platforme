'use client';

import {
  REFUS_PLANIFICATION_PRIME,
  REFUS_RECOMMANDATION_PRIME,
  composerPlanification,
  etatLigne,
  type CampagnePlanification,
  type LignePlanificationPrime,
  type PlanificationPrime,
  type SoumissionPlanificationPrime,
} from '@hrp/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiError, apiFetch } from '@/lib/api';
import { formatCurrency, formatNumber } from '@/lib/format';

/** Trente secondes, comme la saisie d'une évaluation (`HRP-082`). */
export const PERIODE_ENREGISTREMENT_MS = 30_000;

/**
 * Écran `REW-PLN-001` — planification des primes d'une équipe (HRP-121,
 * `EXI-PRI-03`).
 *
 * **Le pied de tableau est la fonction du serveur** (`CA-3`) : l'écran
 * importe `composerPlanification` et `etatLigne`, littéralement celles que
 * le serveur exécute pour sa réponse et pour sa soumission (`HRP-082`,
 * `HRP-107`, `HRP-118`, même engagement). Deux calculs séparés auraient fini
 * par se contredire, et c'est celui de l'écran qu'on aurait cru au moment
 * de répartir.
 *
 * **Le brouillon vit au serveur** (`CA-7`) : chaque ligne s'enregistre à la
 * perte de focus, toutes les trente secondes et en quittant l'écran — en
 * mémoire locale, il se serait perdu au changement de poste (`HRP-107`,
 * même arbitrage). Une ligne n'envoie que **elle-même** : exiger le tableau
 * entier aurait fait d'une sauvegarde partielle un effacement (`HRP-082`).
 *
 * **La campagne est dans l'URL** (`HRP-041`, `HRP-052`) : le lien se
 * partage et la touche « précédent » fonctionne.
 */
export function PlanificationPrimes(): React.JSX.Element {
  const t = useTranslations('planificationPrime');
  const router = useRouter();
  const parametres = useSearchParams();
  const campagnes = useListe<CampagnePlanification>('/primes/campagnes', 0);

  const demandee = parametres.get('campagne');
  const campagneId =
    campagnes.items.find((campagne) => campagne.id === demandee)?.id ??
    campagnes.items[0]?.id ??
    null;

  if (campagnes.chargement) return <p role="status">{t('chargement')}</p>;
  if (campagnes.erreur) return <p role="alert">{t('erreurChargement')}</p>;
  if (campagneId === null) return <p>{t('aucuneCampagne')}</p>;

  return (
    <div className="space-y-6">
      <div className="max-w-sm space-y-1">
        <label htmlFor="campagne-prime" className="text-sm font-medium">
          {t('campagne')}
        </label>
        <select
          id="campagne-prime"
          className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
          value={campagneId}
          onChange={(evenement) =>
            router.replace(`?campagne=${encodeURIComponent(evenement.target.value)}`)
          }
        >
          {campagnes.items.map((campagne) => (
            <option key={campagne.id} value={campagne.id}>
              {t('optionCampagne', { nom: campagne.nom, exercice: campagne.exercice })}
            </option>
          ))}
        </select>
      </div>

      {/* La clé remonte le tableau : son état naît de la campagne, il ne s'y
          synchronise pas (`HRP-039`). */}
      <TableauPlanification key={campagneId} campagneId={campagneId} />
    </div>
  );
}

interface Saisie {
  montant: string;
  justification: string;
}

export function TableauPlanification({ campagneId }: { campagneId: string }): React.JSX.Element {
  const t = useTranslations('planificationPrime');

  const [plan, setPlan] = React.useState<PlanificationPrime | null>(null);
  const [erreurChargement, setErreurChargement] = React.useState(false);
  const [saisies, setSaisies] = React.useState<Record<string, Saisie>>({});
  const [refusParLigne, setRefusParLigne] = React.useState<Record<string, string>>({});
  const [bandeau, setBandeau] = React.useState<string | null>(null);
  const [annonce, setAnnonce] = React.useState<string | null>(null);

  // `sales` vit dans une ref : le minuteur la lit sans que chaque frappe le
  // relance (`HRP-082`, même technique).
  const sales = React.useRef(new Set<string>());
  const courant = React.useRef<{
    plan: PlanificationPrime | null;
    saisies: Record<string, Saisie>;
  }>({ plan: null, saisies: {} });
  React.useEffect(() => {
    courant.current = { plan, saisies };
  });

  React.useEffect(() => {
    let vivant = true;
    apiFetch<PlanificationPrime>(`/primes/campagnes/${campagneId}/equipe`)
      .then((recu) => {
        if (!vivant) return;
        setPlan(recu);
        setSaisies(
          Object.fromEntries(recu.lignes.map((ligne) => [ligne.employeId, saisieDe(ligne)])),
        );
      })
      .catch(() => {
        if (vivant) setErreurChargement(true);
      });
    return () => {
      vivant = false;
    };
  }, [campagneId]);

  const enregistrerLigne = React.useCallback(
    async (employeId: string): Promise<boolean> => {
      const { plan: lu, saisies: etat } = courant.current;
      const saisie = etat[employeId];
      if (!lu || !lu.modifiable || !saisie || !sales.current.has(employeId)) return true;

      const montant = centimesDepuisSaisie(saisie.montant);
      if (montant === 'invalide') {
        setRefusParLigne((avant) => ({ ...avant, [employeId]: t('refus.montantInvalide') }));
        return false;
      }
      sales.current.delete(employeId);

      try {
        const recue = await apiFetch<LignePlanificationPrime>(
          `/primes/campagnes/${campagneId}/equipe/${employeId}`,
          {
            method: 'PUT',
            body: {
              montantCentimes: montant,
              justification: saisie.justification.trim() === '' ? null : saisie.justification,
            },
          },
        );
        // La ligne est reprise — pièce, suggestion figée, statut —, **mais
        // pas la saisie** : la réadopter écraserait la frappe qui a pu
        // avancer pendant l'appel (`HRP-082`).
        setPlan((avant) =>
          avant === null
            ? avant
            : {
                ...avant,
                lignes: avant.lignes.map((ligne) =>
                  ligne.employeId === employeId ? recue : ligne,
                ),
              },
        );
        setRefusParLigne(({ [employeId]: _retire, ...reste }) => reste);
        return true;
      } catch (cause: unknown) {
        sales.current.add(employeId);
        setRefusParLigne((avant) => ({ ...avant, [employeId]: messageDeRefus(cause, t) }));
        return false;
      }
    },
    [campagneId, t],
  );

  const enregistrerTout = React.useCallback(async (): Promise<boolean> => {
    const resultats = await Promise.all([...sales.current].map((id) => enregistrerLigne(id)));
    return resultats.every(Boolean);
  }, [enregistrerLigne]);

  // `CA-7` — toutes les trente secondes, et en quittant l'écran : le
  // nettoyage du dernier effet part sans attendre de réponse, la page qui
  // l'a demandé n'existant plus pour la lire.
  React.useEffect(() => {
    const minuteur = setInterval(() => void enregistrerTout(), PERIODE_ENREGISTREMENT_MS);
    return () => {
      clearInterval(minuteur);
      void enregistrerTout();
    };
  }, [enregistrerTout]);

  if (erreurChargement) return <p role="alert">{t('erreurChargement')}</p>;
  if (!plan) return <p role="status">{t('chargement')}</p>;

  // `CA-3` — la saisie en cours appliquée aux lignes, puis le **calcul du
  // serveur**. Une case illisible ne compte pas : elle est signalée sous
  // son champ, et le total ne fait pas semblant de la connaître.
  const lignes = plan.lignes.map((ligne): LignePlanificationPrime => {
    const saisie = saisies[ligne.employeId];
    if (!saisie) return ligne;
    const montant = centimesDepuisSaisie(saisie.montant);
    return {
      ...ligne,
      montantCentimes: montant === 'invalide' ? ligne.montantCentimes : montant,
      justification: saisie.justification.trim() === '' ? null : saisie.justification,
    };
  });
  const totaux = composerPlanification(lignes, plan.enveloppe);
  const devise = plan.devise;
  const argent = (centimes: number | null): string =>
    centimes === null ? '—' : formatCurrency(centimes / 100, devise);

  const modifier = (employeId: string, suite: Partial<Saisie>) => {
    sales.current.add(employeId);
    setSaisies((avant) => ({
      ...avant,
      [employeId]: { ...(avant[employeId] ?? { montant: '', justification: '' }), ...suite },
    }));
  };

  const soumettre = async (): Promise<void> => {
    setBandeau(null);
    if (!(await enregistrerTout())) {
      setBandeau(t('refus.lignesEnErreur'));
      return;
    }
    try {
      const recue = await apiFetch<SoumissionPlanificationPrime>(
        `/primes/campagnes/${campagneId}/soumettre`,
        { method: 'POST' },
      );
      setPlan(recue.planification);
      setAnnonce(
        recue.horsEnveloppe
          ? t('soumiseHorsEnveloppe', { nombre: recue.recommandationsSoumises })
          : t('soumise', { nombre: recue.recommandationsSoumises }),
      );
    } catch (cause: unknown) {
      setBandeau(messageDeRefus(cause, t));
    }
  };

  return (
    <div className="space-y-4">
      {plan.soumise ? (
        <p role="status" className="bg-muted rounded-md p-3 text-sm">
          {t('lectureSeule')}
        </p>
      ) : null}
      <p className="text-muted-foreground text-sm">{t('mention')}</p>

      {lignes.length === 0 ? (
        <p>{t('equipeVide')}</p>
      ) : (
        <Table>
          <caption className="sr-only">{t('legende', { campagne: plan.campagneNom })}</caption>
          <TableHeader>
            <TableRow>
              <TableHead>{t('colonnes.employe')}</TableHead>
              <TableHead className="text-right">{t('colonnes.score')}</TableHead>
              <TableHead className="text-right">{t('colonnes.base')}</TableHead>
              <TableHead className="text-right">{t('colonnes.suggere')}</TableHead>
              <TableHead>{t('colonnes.recommande')}</TableHead>
              <TableHead className="text-right">{t('colonnes.ecart')}</TableHead>
              <TableHead>{t('colonnes.justification')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lignes.map((ligne) => {
              const saisie = saisies[ligne.employeId] ?? { montant: '', justification: '' };
              const etat = etatLigne(ligne);
              const manquante = totaux.justificationsManquantes.includes(ligne.employeId);
              const refus = refusParLigne[ligne.employeId];
              const idRefus = `refus-${ligne.employeId}`;
              const idMotif = `motif-${ligne.employeId}`;

              return (
                <TableRow key={ligne.employeId}>
                  <TableCell>
                    <div className="font-medium">{ligne.employeNom}</div>
                    <div className="text-muted-foreground text-xs">{ligne.poste}</div>
                    {ligne.motifSansSuggestion !== null ? (
                      // `CA-6` — signalé par un **mot**, jamais par une seule
                      // couleur (`HRP-054`, `HRP-081`).
                      <div id={idMotif} className="text-xs font-medium">
                        {t(`motifs.${ligne.motifSansSuggestion.toLowerCase()}`)}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {ligne.scorePourCent === null
                      ? '—'
                      : `${formatNumber(ligne.scorePourCent / 100, 1)} %`}
                  </TableCell>
                  <TableCell className="text-right">{argent(ligne.baseCentimes)}</TableCell>
                  <TableCell className="text-right">
                    {argent(ligne.montantSuggereCentimes)}
                    {!ligne.suggestionFigee && ligne.montantSuggereCentimes !== null ? (
                      <div className="text-muted-foreground text-xs">{t('provisoire')}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Input
                      inputMode="decimal"
                      aria-label={t('montantPour', { employe: ligne.employeNom })}
                      aria-describedby={
                        [refus ? idRefus : null, ligne.motifSansSuggestion ? idMotif : null]
                          .filter(Boolean)
                          .join(' ') || undefined
                      }
                      aria-invalid={refus ? true : undefined}
                      readOnly={!ligne.modifiable}
                      value={saisie.montant}
                      onChange={(evenement) =>
                        modifier(ligne.employeId, { montant: evenement.target.value })
                      }
                      onBlur={() => void enregistrerLigne(ligne.employeId)}
                    />
                    {refus ? (
                      <p id={idRefus} role="alert" className="text-destructive mt-1 text-xs">
                        {refus}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {etat.ecartPourCent === null
                      ? '—'
                      : `${etat.ecartPourCent > 0 ? '+' : ''}${formatNumber(etat.ecartPourCent / 100, 1)} %`}
                  </TableCell>
                  <TableCell>
                    {etat.justificationRequise || saisie.justification !== '' ? (
                      <>
                        <textarea
                          className="border-input bg-background w-full min-w-48 rounded-md border p-2 text-sm"
                          rows={2}
                          aria-label={t('justificationPour', { employe: ligne.employeNom })}
                          aria-required={etat.justificationRequise}
                          readOnly={!ligne.modifiable}
                          value={saisie.justification}
                          onChange={(evenement) =>
                            modifier(ligne.employeId, { justification: evenement.target.value })
                          }
                          onBlur={() => void enregistrerLigne(ligne.employeId)}
                        />
                        {manquante ? (
                          <p className="text-xs font-medium">{t('justificationRequise')}</p>
                        ) : null}
                      </>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <tfoot className="border-t font-medium">
            <TableRow>
              <TableCell colSpan={4}>
                {t('total', { saisies: totaux.lignesSaisies, lignes: totaux.lignes })}
              </TableCell>
              <TableCell colSpan={3}>
                <output aria-live="polite">{argent(totaux.totalRecommandeCentimes)}</output>
              </TableCell>
            </TableRow>
          </tfoot>
        </Table>
      )}

      <Enveloppe plan={plan} reste={totaux.resteCentimes} horsEnveloppe={totaux.horsEnveloppe} />

      {bandeau ? (
        <p role="alert" className="text-destructive text-sm">
          {bandeau}
        </p>
      ) : null}
      {annonce ? <p role="status">{annonce}</p> : null}

      {plan.modifiable ? (
        <div className="space-y-1">
          {totaux.horsEnveloppe ? (
            <p className="text-sm">{t('avertissementHorsEnveloppe')}</p>
          ) : null}
          <Button onClick={() => void soumettre()}>{t('soumettre')}</Button>
        </div>
      ) : null}
    </div>
  );
}

/** `CA-3`, `CA-4` — l'enveloppe face au total, dite par des mots. */
function Enveloppe({
  plan,
  reste,
  horsEnveloppe,
}: {
  plan: PlanificationPrime;
  reste: number | null;
  horsEnveloppe: boolean;
}): React.JSX.Element {
  const t = useTranslations('planificationPrime');
  const argent = (centimes: number): string => formatCurrency(centimes / 100, plan.devise);

  if (plan.enveloppe === null) {
    // **Rien d'alloué n'est pas zéro** (`HRP-083`) : on le dit, on n'affiche
    // pas « 0 € disponibles ».
    return <p className="text-sm">{t('sansEnveloppe', { exercice: plan.exercice })}</p>;
  }

  return (
    <dl className="grid gap-2 text-sm sm:grid-cols-3" aria-live="polite">
      <div>
        <dt className="text-muted-foreground">
          {t('enveloppe', { departement: plan.enveloppe.departement, exercice: plan.exercice })}
        </dt>
        <dd>{argent(plan.enveloppe.plafondCentimes)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('disponible')}</dt>
        <dd>{argent(plan.enveloppe.disponibleCentimes)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('reste')}</dt>
        <dd className="font-medium">
          {reste === null ? '—' : argent(reste)}
          {horsEnveloppe ? ` — ${t('horsEnveloppe')}` : ''}
        </dd>
      </div>
    </dl>
  );
}

function saisieDe(ligne: LignePlanificationPrime): Saisie {
  return {
    montant: ligne.montantCentimes === null ? '' : texteDepuisCentimes(ligne.montantCentimes),
    justification: ligne.justification ?? '',
  };
}

/**
 * La saisie d'un montant ramenée à des **centimes entiers**, sans passer par
 * un flottant (ADR 0001) : « 1 200,5 » vaut 120 050. Une case vide est
 * `null` — **rien n'est pas zéro** (`HRP-083`) —, une saisie illisible est
 * dite telle plutôt que devinée.
 */
export function centimesDepuisSaisie(texte: string): number | null | 'invalide' {
  const nettoye = texte.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (nettoye === '') return null;
  const correspondance = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(nettoye);
  if (!correspondance) return 'invalide';
  const entiers = Number(correspondance[1]);
  const decimales = Number((correspondance[2] ?? '').padEnd(2, '0'));
  return entiers * 100 + decimales;
}

export function texteDepuisCentimes(centimes: number): string {
  const entiers = Math.trunc(centimes / 100);
  const reste = centimes % 100;
  return reste === 0 ? String(entiers) : `${String(entiers)},${String(reste).padStart(2, '0')}`;
}

function messageDeRefus(
  cause: unknown,
  t: (cle: string, params?: Record<string, string | number>) => string,
): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  const regle = cause.details?.[0]?.rule;
  switch (regle) {
    case REFUS_RECOMMANDATION_PRIME.JUSTIFICATION_REQUISE:
    case REFUS_PLANIFICATION_PRIME.JUSTIFICATIONS_MANQUANTES:
      return t('refus.justificationRequise');
    case REFUS_PLANIFICATION_PRIME.SOUMISE:
    case REFUS_RECOMMANDATION_PRIME.RECOMMANDATION_FIGEE:
      return t('refus.soumise');
    case REFUS_PLANIFICATION_PRIME.INCOMPLETE:
      return t('refus.incomplete', { nombre: cause.details?.length ?? 0 });
    case REFUS_PLANIFICATION_PRIME.VIDE:
      return t('refus.vide');
    case REFUS_RECOMMANDATION_PRIME.PROPRE_DOSSIER:
      return t('refus.propreDossier');
    default:
      return t('refus.inattendu');
  }
}
