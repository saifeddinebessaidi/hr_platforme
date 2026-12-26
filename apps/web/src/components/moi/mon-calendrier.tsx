'use client';

import type { AbsenceCollegue, JourMonCalendrier, MonAbsence, MonCalendrier } from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { dateFr, moisFr } from '@/lib/format';

/**
 * Mon calendrier — zone calendrier de Mon espace (HRP-072, `EXI-ESP-04`,
 * `CA-ESP-03`).
 *
 * Trois décisions le structurent.
 *
 * **L'écran ne sait pas ce qu'est un type de congé de collègue**, et c'est
 * tout l'objet du ticket : la réponse n'en porte pas. « Absent(e) » est un
 * texte d'interface écrit ici, pas une valeur reçue — ce qui rend
 * `RG-CON-05` indépendante de ce fichier. Mes propres congés, eux, portent
 * leur type et leur statut (`CA-3`).
 *
 * **La grille arrive faite** : le serveur rend des jours, pas des
 * intervalles (`HRP-065`, même décision). Découper une absence en cases est
 * un calcul de dates, que le navigateur aurait refait dans sa convention de
 * fuseau.
 *
 * **Les deux vues coexistent et le CSS choisit** (`CA-6`) : une bascule
 * mesurée en JavaScript rendrait la mauvaise vue le temps d'un battement, et
 * aucune des deux pendant l'hydratation.
 */

/** Lundi en tête, comme le calendrier du manager. */
const JOURS_SEMAINE = [1, 2, 3, 4, 5, 6, 0] as const;

export function MonCalendrierEcran(): React.JSX.Element {
  const t = useTranslations('monCalendrier');
  const tErreurs = useTranslations('erreurs');
  const [mois, setMois] = React.useState<string | null>(null);

  const calendrier = useRessource<MonCalendrier>(
    mois === null ? '/moi/calendrier' : `/moi/calendrier?mois=${mois}`,
    0,
  );

  if (calendrier.chargement) return <p role="status">{t('chargement')}</p>;

  if (!calendrier.valeur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {tErreurs(calendrier.erreur ?? 'INTERNAL_ERROR')}
      </p>
    );
  }

  const mien = calendrier.valeur;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => setMois(decaler(mien.mois, -1))}>
          {t('moisPrecedent')}
        </Button>
        <span className="min-w-36 text-center font-semibold capitalize">{moisFr(mien.mois)}</span>
        <Button variant="outline" onClick={() => setMois(decaler(mien.mois, 1))}>
          {t('moisSuivant')}
        </Button>
      </div>

      {/* Grand écran : la grille mensuelle. */}
      <div className="hidden md:block">
        <Grille calendrier={mien} />
      </div>

      {/* `CA-6` — téléphone : une liste par jour, sans défilement horizontal. */}
      <div className="md:hidden">
        <ListeParJour calendrier={mien} />
      </div>

      <Link className="text-sm underline" href="/moi">
        {t('retour')}
      </Link>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grand écran
// ---------------------------------------------------------------------------

function Grille({ calendrier }: { calendrier: MonCalendrier }): React.JSX.Element {
  const t = useTranslations('monCalendrier');
  const premier = calendrier.jours[0];
  const decalage = premier ? indexDansLaSemaine(premier.date) : 0;

  return (
    <table className="border-border-soft bg-card shadow-card w-full table-fixed border-separate border-spacing-1 rounded-xl border p-3 text-sm">
      <caption className="sr-only">{t('legende', { mois: moisFr(calendrier.mois) })}</caption>
      <thead>
        <tr>
          {JOURS_SEMAINE.map((jour) => (
            <th key={jour} scope="col" className="text-muted-foreground p-1 text-xs font-medium">
              {t(`jours.${String(jour)}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {decouperEnSemaines(calendrier.jours, decalage).map((semaine, index) => (
          <tr key={semaine.find((jour) => jour !== null)?.date ?? String(index)}>
            {semaine.map((jour, position) => (
              <td
                key={jour?.date ?? `vide-${String(index)}-${String(position)}`}
                className="border-border-soft h-24 rounded-lg border p-1.5 align-top"
              >
                {jour ? <Case jour={jour} calendrier={calendrier} /> : null}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Case({
  jour,
  calendrier,
}: {
  jour: JourMonCalendrier;
  calendrier: MonCalendrier;
}): React.JSX.Element {
  const t = useTranslations('monCalendrier');

  return (
    <div className="space-y-0.5">
      <span className="text-xs font-medium">{jour.date.slice(8)}</span>

      {/* `CA-5` — le férié est nommé, et n'efface pas les absences du jour. */}
      {jour.ferie ? <p className="text-muted-foreground text-xs">{jour.ferie}</p> : null}

      {miennesDuJour(jour, calendrier).map((absence) => (
        <p
          key={absence.demandeId}
          className={`truncate rounded px-1.5 py-0.5 text-xs font-medium ${
            absence.statut === 'EN_ATTENTE'
              ? 'bg-pending-surface text-pending-on-surface'
              : 'bg-success-surface text-success-on-surface'
          }`}
        >
          {absence.statut === 'EN_ATTENTE'
            ? t('mienneEnAttente', { type: absence.typeLibelle })
            : t('mienne', { type: absence.typeLibelle })}
        </p>
      ))}

      {collequesDuJour(jour, calendrier).map((collegue) => (
        <p
          key={collegue.employeId}
          className="bg-muted text-muted-foreground truncate rounded px-1.5 py-0.5 text-xs"
        >
          {t('absentCollegue', { nom: collegue.nom })}
        </p>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Téléphone
// ---------------------------------------------------------------------------

function ListeParJour({ calendrier }: { calendrier: MonCalendrier }): React.JSX.Element {
  const t = useTranslations('monCalendrier');

  const jours = calendrier.jours.filter(
    (jour) => jour.ferie !== null || jour.miennes.length > 0 || jour.collegues.length > 0,
  );

  if (jours.length === 0) return <p className="text-muted-foreground text-sm">{t('vide')}</p>;

  return (
    <ul className="divide-border divide-y">
      {jours.map((jour) => (
        <li key={jour.date} className="space-y-1 py-2">
          <span className="text-sm font-medium">{dateFr(jour.date)}</span>

          {jour.ferie ? (
            <p className="text-muted-foreground text-xs">{t('ferie', { libelle: jour.ferie })}</p>
          ) : null}

          <ul className="space-y-0.5">
            {miennesDuJour(jour, calendrier).map((absence) => (
              <li key={absence.demandeId} className="text-sm font-medium">
                {absence.statut === 'EN_ATTENTE'
                  ? t('mienneEnAttente', { type: absence.typeLibelle })
                  : t('mienne', { type: absence.typeLibelle })}
              </li>
            ))}
            {collequesDuJour(jour, calendrier).map((collegue) => (
              <li key={collegue.employeId} className="text-muted-foreground text-sm">
                {t('absentCollegue', { nom: collegue.nom })}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Outillage
// ---------------------------------------------------------------------------

function miennesDuJour(jour: JourMonCalendrier, calendrier: MonCalendrier): MonAbsence[] {
  return calendrier.miennes.filter((absence) => jour.miennes.includes(absence.demandeId));
}

function collequesDuJour(jour: JourMonCalendrier, calendrier: MonCalendrier): AbsenceCollegue[] {
  // Un collègue peut porter deux absences qui se touchent : la grille l'a
  // déjà dédoublonné, c'est elle qui fait foi.
  return jour.collegues.flatMap((employeId) => {
    const absence = calendrier.collegues.find((a) => a.employeId === employeId);
    return absence ? [absence] : [];
  });
}

/** Position d'une date dans une semaine qui commence le lundi. */
function indexDansLaSemaine(date: string): number {
  const jour = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return JOURS_SEMAINE.indexOf(jour as (typeof JOURS_SEMAINE)[number]);
}

/** Les jours du mois, en lignes de sept, la première décalée. */
function decouperEnSemaines(
  jours: readonly JourMonCalendrier[],
  decalage: number,
): (JourMonCalendrier | null)[][] {
  const cases: (JourMonCalendrier | null)[] = [...Array<null>(decalage).fill(null), ...jours];
  while (cases.length % 7 !== 0) cases.push(null);

  const semaines: (JourMonCalendrier | null)[][] = [];
  for (let index = 0; index < cases.length; index += 7) {
    semaines.push(cases.slice(index, index + 7));
  }
  return semaines;
}

/** Mois voisin, en `AAAA-MM`. Le calcul reste en entiers : pas de fuseau. */
function decaler(mois: string, pas: number): string {
  const [annee, numero] = mois.split('-').map(Number) as [number, number];
  const total = annee * 12 + (numero - 1) + pas;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`;
}
