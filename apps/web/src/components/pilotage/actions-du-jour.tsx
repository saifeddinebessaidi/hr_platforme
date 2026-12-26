'use client';

import type {
  ActionPilotage,
  ActionsDuJour,
  ElementAction,
  SectionActions,
  SeveriteAction,
  SourceAction,
} from '@hrp/shared';
import { PERMISSIONS } from '@hrp/shared';
import { CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';

/**
 * « À traiter aujourd'hui » — le centre d'actions des RH.
 *
 * L'écran **ne calcule rien** : gravités, échéances, regroupements et
 * verdict « à jour » viennent du serveur, qui les tient des règles de chaque
 * domaine (`HRP-065`, `HRP-092`, `HRP-096`). Le recalculer ici aurait fait
 * la seconde vérité — celle qu'on lit au moment de décider de relancer.
 *
 * **Tout vert se dit en une phrase**, en tête et sans rien à parcourir ;
 * sinon chaque action nomme **qui** doit agir, **sur quoi** et **pour
 * quand**, la gravité étant dite par un **mot** et non par une couleur
 * (`HRP-054`, `HRP-081`).
 */
/** Clés de traduction — les identifiants du contrat restent en capitales. */
const CLE_SEVERITE: Readonly<Record<SeveriteAction, string>> = {
  EN_RETARD: 'enRetard',
  AUJOURDHUI: 'aujourdhui',
  BIENTOT: 'bientot',
};

const CLE_SOURCE: Readonly<Record<SourceAction, string>> = {
  CONGES: 'conges',
  EVALUATIONS: 'evaluations',
  CHECKLISTS: 'checklists',
  DOCUMENTS: 'documents',
  MODIFICATIONS_DOSSIER: 'modificationsDossier',
};

export function ActionsDuJourEcran(): React.JSX.Element {
  const t = useTranslations('pilotageActions');
  const tErreurs = useTranslations('erreurs');
  const droits = usePermissions();
  const peutRelancer = droits.has(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER);

  const [vue, setVue] = React.useState<ActionsDuJour | null>(null);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [refus, setRefus] = React.useState<{ regle: string | null; code: string } | null>(null);
  const [envoiEnCours, setEnvoiEnCours] = React.useState<string | null>(null);

  const charger = React.useCallback(() => {
    apiFetch<ActionsDuJour>('/pilotage/actions')
      .then((recu) => {
        setVue(recu);
        setErreur(null);
      })
      .catch((cause: unknown) => {
        setErreur(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR');
      });
  }, []);

  React.useEffect(charger, [charger]);

  /** La relance de `HRP-092`, empruntée telle quelle : même route, mêmes refus. */
  const relancer = async (action: ActionPilotage): Promise<void> => {
    if (action.relance === null) return;
    setEnvoiEnCours(action.cle);
    setRefus(null);
    try {
      await apiFetch(`/performance/campagnes/${action.relance.campagneId}/relancer`, {
        method: 'POST',
        body: { evaluateurId: action.relance.evaluateurId },
      });
      charger();
    } catch (cause: unknown) {
      setRefus(
        cause instanceof ApiError
          ? { regle: cause.details?.[0]?.rule ?? null, code: cause.code }
          : { regle: null, code: 'INTERNAL_ERROR' },
      );
    } finally {
      setEnvoiEnCours(null);
    }
  };

  if (erreur !== null) return <p role="alert">{tErreurs(erreur)}</p>;
  if (vue === null) return <p role="status">{t('chargement')}</p>;

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('date', { date: formatDate(vue.date) })}</p>
      </header>

      <Bilan vue={vue} />

      {refus === null ? null : (
        <p role="alert" className="text-destructive text-sm font-medium">
          {refus.regle === null ? tErreurs(refus.code) : t(`refus.${refus.regle}`)}
        </p>
      )}

      {vue.sections.map((section) => (
        <Section
          key={section.source}
          section={section}
          peutRelancer={peutRelancer}
          envoiEnCours={envoiEnCours}
          onRelancer={(action) => void relancer(action)}
        />
      ))}
    </div>
  );
}

/** Le verdict en tête : vert en une phrase, sinon le compte par gravité. */
function Bilan({ vue }: { vue: ActionsDuJour }): React.JSX.Element {
  const t = useTranslations('pilotageActions');

  if (vue.aJour) {
    return (
      <section
        aria-labelledby="pilotage-bilan"
        className="border-border-soft bg-card shadow-card flex items-start gap-3 rounded-xl border p-4"
      >
        <CheckCircle2 aria-hidden="true" className="text-primary mt-0.5 size-6 shrink-0" />
        <div className="space-y-1">
          <h2 id="pilotage-bilan" className="text-lg font-semibold">
            {t('aJour.titre')}
          </h2>
          <p className="text-muted-foreground text-sm">
            {vue.compte.BIENTOT > 0
              ? t('aJour.bientot', { nombre: vue.compte.BIENTOT })
              : t('aJour.rien')}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="pilotage-bilan"
      className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
    >
      <h2 id="pilotage-bilan" className="text-lg font-semibold">
        {t('aTraiter.titre')}
      </h2>
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {(['EN_RETARD', 'AUJOURDHUI', 'BIENTOT'] as const).map((severite) => (
          <li key={severite}>
            {t(`compte.${CLE_SEVERITE[severite]}`, { nombre: vue.compte[severite] })}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Section({
  section,
  peutRelancer,
  envoiEnCours,
  onRelancer,
}: {
  section: SectionActions;
  peutRelancer: boolean;
  envoiEnCours: string | null;
  onRelancer: (action: ActionPilotage) => void;
}): React.JSX.Element {
  const t = useTranslations('pilotageActions');
  const id = `pilotage-section-${section.source}`;

  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="text-base font-semibold">
        {t(`sources.${CLE_SOURCE[section.source]}`)}
      </h2>

      {section.actions.etat === 'erreur' ? (
        // Une section en échec n'est pas « rien à faire » : on ne sait pas.
        <p role="alert" className="text-destructive text-sm">
          {t('sectionEnEchec')}
        </p>
      ) : section.actions.valeur.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('sectionVide')}</p>
      ) : (
        <ul className="space-y-3">
          {section.actions.valeur.map((action) => (
            <Action
              key={action.cle}
              action={action}
              peutRelancer={peutRelancer}
              enCours={envoiEnCours === action.cle}
              onRelancer={onRelancer}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Action({
  action,
  peutRelancer,
  enCours,
  onRelancer,
}: {
  action: ActionPilotage;
  peutRelancer: boolean;
  enCours: boolean;
  onRelancer: (action: ActionPilotage) => void;
}): React.JSX.Element {
  const t = useTranslations('pilotageActions');
  const qui = nomDuResponsable(action, t);

  return (
    <li className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <p className="font-medium">
            <Severite severite={action.severite} /> {qui}
          </p>
          <p className="text-sm">
            {t(`resume.${CLE_SOURCE[action.source]}`, {
              nombre: action.nombre,
              contexte: action.contexte ?? '',
            })}
            {action.echeance === null
              ? null
              : ` ${t('avant', { date: formatDate(action.echeance) })}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {action.lien === null ? null : (
            <Link
              href={action.lien}
              className="border-border hover:bg-muted inline-flex min-h-9 items-center rounded-md border px-3 text-sm"
            >
              {t('ouvrir')}
            </Link>
          )}
          {action.relanceeAujourdhui ? (
            <span className="text-muted-foreground inline-flex items-center text-sm">
              {t('dejaRelance')}
            </span>
          ) : action.relance !== null && peutRelancer ? (
            <Button
              type="button"
              size="sm"
              disabled={enCours}
              aria-label={t('relancerPour', { nom: qui })}
              onClick={() => onRelancer(action)}
            >
              {t('relancer')}
            </Button>
          ) : null}
        </div>
      </div>

      {action.elements.length === 0 ? null : (
        <ul className="divide-border divide-y text-sm">
          {action.elements.map((element) => (
            <Element key={element.id} element={element} />
          ))}
          {action.nombre > action.elements.length ? (
            <li className="text-muted-foreground py-1">
              {t('etAutres', { nombre: action.nombre - action.elements.length })}
            </li>
          ) : null}
        </ul>
      )}
    </li>
  );
}

function Element({ element }: { element: ElementAction }): React.JSX.Element {
  const t = useTranslations('pilotageActions');
  const libelle =
    element.lien === null ? (
      element.libelle
    ) : (
      <Link href={element.lien} className="underline">
        {element.libelle}
      </Link>
    );

  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-1.5">
      <span className="min-w-0">
        {libelle}
        {element.sujet === null ? null : (
          <span className="text-muted-foreground"> {t('sujet', { nom: element.sujet })}</span>
        )}
        {element.periode === null ? null : (
          <span className="text-muted-foreground">
            {' '}
            {t('periode', {
              debut: formatDate(element.periode.debut),
              fin: formatDate(element.periode.fin),
            })}
          </span>
        )}
      </span>
      <span className="text-muted-foreground shrink-0">
        <Severite severite={element.severite} />
        {element.echeance === null
          ? null
          : ` ${t('echeanceElement', { date: formatDate(element.echeance) })}`}
      </span>
    </li>
  );
}

/** La gravité **par un mot** ; la couleur n'en est que l'accompagnement. */
function Severite({ severite }: { severite: SeveriteAction }): React.JSX.Element {
  const t = useTranslations('pilotageActions');
  const ton =
    severite === 'EN_RETARD'
      ? 'text-destructive'
      : severite === 'AUJOURDHUI'
        ? 'text-foreground'
        : 'text-muted-foreground';
  return (
    <span className={`${ton} text-xs font-semibold uppercase`}>
      {t(`severite.${CLE_SEVERITE[severite]}`)}
    </span>
  );
}

function nomDuResponsable(action: ActionPilotage, t: (cle: string) => string): string {
  switch (action.responsable.type) {
    case 'PERSONNE':
      return action.responsable.nom === '' ? t('responsable.inconnu') : action.responsable.nom;
    case 'RH':
      return t('responsable.rh');
    case 'PERSONNE_A_DESIGNER':
      return t('responsable.aDesigner');
  }
}
