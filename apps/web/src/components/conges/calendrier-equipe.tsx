'use client';

import type { AbsenceCalendrier, CalendrierEquipe, JourCalendrier } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { dateFr } from '@/lib/format';

/**
 * Calendrier d'équipe — zone 2 de `LEA-DSH-001` (HRP-065).
 *
 * Quatre décisions tiennent ce composant.
 *
 * **La grille arrive faite.** Le serveur rend des **jours**, pas des
 * intervalles : découper une absence du 3 au 9 en cases est un calcul de
 * dates, et le navigateur l'aurait refait dans sa propre convention de
 * fuseau — celle qui fait basculer un congé d'un jour selon l'endroit d'où
 * l'on regarde. Ici on peint, on ne calcule pas.
 *
 * **Les deux vues existent toutes les deux, et le CSS choisit** (`CA-6`).
 * Une bascule mesurée en JavaScript aurait rendu, le temps d'un battement,
 * la mauvaise vue sur un téléphone — et surtout aucune des deux pendant
 * l'hydratation. Deux arbres, une requête média : la vue liste est la seule
 * rendue sous `md`, et elle n'a aucun défilement horizontal.
 *
 * **Rien ne tient à la seule couleur** (`HRP-054`, même règle). La couleur du
 * type aide au repérage ; le type est **écrit**, le jour tendu porte un mot,
 * et le jour férié son libellé.
 *
 * **Un jour férié n'est pas une absence** (`CA-7`) : il est peint en fond et
 * nommé, et les absences de ce jour restent affichées — les effacer aurait
 * fait disparaître du calendrier un congé pourtant posé.
 */

/** Lundi en tête : la semaine de travail commence là où elle commence. */
const JOURS_SEMAINE = [1, 2, 3, 4, 5, 6, 0] as const;

export function CalendrierEquipeVue({
  calendrier,
}: {
  calendrier: CalendrierEquipe;
}): React.JSX.Element {
  const t = useTranslations('conges');

  const absencesParJour = React.useMemo(() => indexerLesAbsences(calendrier), [calendrier]);

  return (
    <section aria-labelledby="calendrier-titre" className="space-y-3">
      <h2 id="calendrier-titre" className="text-sm font-semibold">
        {t('tableauDeBord.sections.calendrier')}
      </h2>

      {calendrier.absences.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('tableauDeBord.calendrierVide')}</p>
      ) : null}

      {/* Grand écran : la grille mensuelle. */}
      <div className="hidden md:block">
        <Grille calendrier={calendrier} absencesParJour={absencesParJour} />
      </div>

      {/* `CA-6` — téléphone : une liste par jour, sans défilement horizontal. */}
      <div className="md:hidden">
        <ListeParJour calendrier={calendrier} absencesParJour={absencesParJour} />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Grand écran
// ---------------------------------------------------------------------------

function Grille({
  calendrier,
  absencesParJour,
}: {
  calendrier: CalendrierEquipe;
  absencesParJour: Map<string, AbsenceCalendrier[]>;
}): React.JSX.Element {
  const t = useTranslations('conges');

  // Les cases vides d'avant le premier jour : la grille commence un lundi.
  const premier = calendrier.jours[0];
  const decalage = premier ? indexDansLaSemaine(premier.date) : 0;

  return (
    <table className="border-border-soft bg-card shadow-card w-full table-fixed border-separate border-spacing-1 rounded-xl border p-3 text-sm">
      <caption className="sr-only">
        {t('tableauDeBord.calendrierLegende', { mois: calendrier.mois })}
      </caption>
      <thead>
        <tr>
          {JOURS_SEMAINE.map((jour) => (
            <th key={jour} scope="col" className="text-muted-foreground p-1 text-xs font-medium">
              {t(`tableauDeBord.jours.${String(jour)}`)}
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
                {jour ? <Case jour={jour} absences={absencesParJour.get(jour.date) ?? []} /> : null}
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
  absences,
}: {
  jour: JourCalendrier;
  absences: readonly AbsenceCalendrier[];
}): React.JSX.Element {
  const t = useTranslations('conges');

  return (
    <div className={jour.ferie ? 'bg-muted -m-1 h-full p-1' : 'h-full'}>
      <div className="flex items-baseline justify-between gap-1">
        <span className="text-xs font-medium">{Number(jour.date.slice(8, 10))}</span>
        {/* `CA-4` — le mot, pas seulement la teinte. */}
        {jour.tendu ? (
          <span className="text-destructive text-[0.65rem] font-semibold">
            {t('tableauDeBord.tendu')}
          </span>
        ) : null}
      </div>

      {jour.ferie ? (
        <p className="text-muted-foreground truncate text-[0.65rem]">{jour.ferie}</p>
      ) : null}

      <ul className="mt-1 space-y-0.5">
        {absences.map((absence) => (
          <li key={absence.demandeId} className="flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: absence.typeCouleur }}
            />
            <span className="truncate text-[0.7rem]">
              {absence.statut === 'EN_ATTENTE'
                ? t('tableauDeBord.absenceEnAttente', {
                    nom: absence.nom,
                    type: absence.typeLibelle,
                  })
                : t('tableauDeBord.absence', { nom: absence.nom, type: absence.typeLibelle })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Téléphone — CA-6
// ---------------------------------------------------------------------------

function ListeParJour({
  calendrier,
  absencesParJour,
}: {
  calendrier: CalendrierEquipe;
  absencesParJour: Map<string, AbsenceCalendrier[]>;
}): React.JSX.Element {
  const t = useTranslations('conges');

  // Seuls les jours qui disent quelque chose : trente lignes vides se
  // feraient défiler pour rien.
  const jours = calendrier.jours.filter(
    (jour) => jour.ferie !== null || (absencesParJour.get(jour.date)?.length ?? 0) > 0,
  );

  if (jours.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('tableauDeBord.calendrierVide')}</p>;
  }

  return (
    <ul className="divide-border divide-y">
      {jours.map((jour) => (
        <li key={jour.date} className="space-y-1 py-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-sm font-medium">{dateFr(jour.date)}</span>
            {jour.tendu ? (
              <span className="text-destructive text-xs font-semibold">
                {t('tableauDeBord.tendu')}
              </span>
            ) : null}
          </div>
          {jour.ferie ? <p className="text-muted-foreground text-xs">{jour.ferie}</p> : null}
          <ul className="space-y-0.5">
            {(absencesParJour.get(jour.date) ?? []).map((absence) => (
              <li key={absence.demandeId} className="text-sm">
                {absence.statut === 'EN_ATTENTE'
                  ? t('tableauDeBord.absenceEnAttente', {
                      nom: absence.nom,
                      type: absence.typeLibelle,
                    })
                  : t('tableauDeBord.absence', { nom: absence.nom, type: absence.typeLibelle })}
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

/**
 * Les absences, rangées par jour.
 *
 * Fait une fois pour toute la grille : poser la question à chaque case
 * aurait parcouru la liste trente fois, et le mois d'une équipe de cent
 * personnes n'est plus une petite liste.
 */
function indexerLesAbsences(calendrier: CalendrierEquipe): Map<string, AbsenceCalendrier[]> {
  const index = new Map<string, AbsenceCalendrier[]>();
  for (const jour of calendrier.jours) {
    index.set(
      jour.date,
      calendrier.absences.filter(
        (absence) => absence.debut <= jour.date && jour.date <= absence.fin,
      ),
    );
  }
  return index;
}

/** Position d'une date dans une semaine qui commence le lundi. */
function indexDansLaSemaine(date: string): number {
  const jour = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return JOURS_SEMAINE.indexOf(jour as (typeof JOURS_SEMAINE)[number]);
}

/** Les jours du mois, en lignes de sept, la première décalée. */
function decouperEnSemaines(
  jours: readonly JourCalendrier[],
  decalage: number,
): (JourCalendrier | null)[][] {
  const cases: (JourCalendrier | null)[] = [...Array<null>(decalage).fill(null), ...jours];
  while (cases.length % 7 !== 0) cases.push(null);

  const semaines: (JourCalendrier | null)[][] = [];
  for (let index = 0; index < cases.length; index += 7) {
    semaines.push(cases.slice(index, index + 7));
  }
  return semaines;
}
