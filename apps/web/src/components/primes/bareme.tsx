'use client';

import {
  CENTIEMES_DE_POUR_CENT,
  MULTIPLICATEUR_MAX,
  MULTIPLICATEUR_UNITE,
  SCORE_BAREME_MAX,
  SCORE_BAREME_MIN,
  TRANCHES_MAX,
  etatBareme,
  type TrancheMultiplicateur,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatNumber } from '@/lib/format';

/**
 * Barème de multiplicateurs, avec son **contrôle visuel** (`HRP-118`,
 * `CA-2`).
 *
 * **Le contrôle et le refus sont le même calcul** : l'écran importe
 * `etatBareme`, littéralement la fonction que le service exécute et que le
 * schéma applique (`HRP-076`, `HRP-082`, `HRP-107`, même engagement). Deux
 * calculs séparés se seraient contredits — l'indicateur annonçant « complet »
 * devant un bouton qui refuse —, et c'est l'indicateur qu'on aurait cru.
 *
 * **La barre est `aria-hidden`, la liste est l'information** (`HRP-054`,
 * `HRP-094`, `HRP-096`) : une couverture dessinée ne se lit pas au lecteur
 * d'écran, et les trous comme les recouvrements sont **nommés avec leurs
 * bornes** — sur dix tranches, retrouver à la main laquelle chevauche
 * laquelle est le travail qu'un message doit éviter (`HRP-076`).
 *
 * **Les bornes sont dites une fois**, sous le tableau : `[min, max[`, la
 * plus haute fermant le domaine. Sans cette phrase, « de 70 à 90 » et « de
 * 90 à 100 » laisseraient douter de qui prend 90 — c'est-à-dire le
 * recouvrement que `CA-2` existe pour écarter.
 */
export function Bareme({
  tranches,
  lectureSeule,
  onChange,
}: {
  tranches: readonly TrancheMultiplicateur[];
  lectureSeule: boolean;
  onChange: (tranches: readonly TrancheMultiplicateur[]) => void;
}): React.JSX.Element {
  const t = useTranslations('politiquePrime.bareme');
  const etat = etatBareme(tranches);

  const modifier = (index: number, champs: Partial<TrancheMultiplicateur>): void => {
    onChange(
      tranches.map((tranche, rang) => (rang === index ? { ...tranche, ...champs } : tranche)),
    );
  };

  const ajouter = (): void => {
    const derniere = tranches.at(-1);
    const depart = derniere ? Math.min(derniere.scoreMax, SCORE_BAREME_MAX) : SCORE_BAREME_MIN;
    onChange([
      ...tranches,
      {
        scoreMin: depart,
        scoreMax: SCORE_BAREME_MAX,
        multiplicateur: MULTIPLICATEUR_UNITE,
      },
    ]);
  };

  return (
    <div className="space-y-4">
      <table className="w-full text-sm">
        <caption className="sr-only">{t('legende')}</caption>
        <thead>
          <tr className="text-muted-foreground text-left">
            <th scope="col" className="py-1">
              {t('scoreMin')}
            </th>
            <th scope="col" className="py-1">
              {t('scoreMax')}
            </th>
            <th scope="col" className="py-1">
              {t('multiplicateur')}
            </th>
            <th scope="col" className="py-1">
              <span className="sr-only">{t('actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {tranches.map((tranche, index) => (
            <tr key={`${String(index)}`} className="border-border border-t">
              <td className="py-1 pr-2">
                <Input
                  aria-label={t('scoreMinDe', { rang: index + 1 })}
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  disabled={lectureSeule}
                  value={tranche.scoreMin / 100}
                  onChange={(evenement) => {
                    modifier(index, { scoreMin: Math.round(Number(evenement.target.value) * 100) });
                  }}
                />
              </td>
              <td className="py-1 pr-2">
                <Input
                  aria-label={t('scoreMaxDe', { rang: index + 1 })}
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  disabled={lectureSeule}
                  value={tranche.scoreMax / 100}
                  onChange={(evenement) => {
                    modifier(index, { scoreMax: Math.round(Number(evenement.target.value) * 100) });
                  }}
                />
              </td>
              <td className="py-1 pr-2">
                <Input
                  aria-label={t('multiplicateurDe', { rang: index + 1 })}
                  type="number"
                  min={0}
                  max={MULTIPLICATEUR_MAX / MULTIPLICATEUR_UNITE}
                  step={0.05}
                  disabled={lectureSeule}
                  value={tranche.multiplicateur / MULTIPLICATEUR_UNITE}
                  onChange={(evenement) => {
                    modifier(index, {
                      multiplicateur: Math.round(
                        Number(evenement.target.value) * MULTIPLICATEUR_UNITE,
                      ),
                    });
                  }}
                />
              </td>
              <td className="py-1">
                {lectureSeule ? null : (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      onChange(tranches.filter((_, rang) => rang !== index));
                    }}
                  >
                    {t('retirer')}
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="text-muted-foreground text-sm">{t('bornes')}</p>

      {lectureSeule || tranches.length >= TRANCHES_MAX ? null : (
        <Button type="button" variant="secondary" onClick={ajouter}>
          {t('ajouter')}
        </Button>
      )}

      <Couverture tranches={tranches} />

      {/* `CA-2` — l'anomalie est signalée **avant** la tentative
          d'enregistrement, et elle nomme la plage en cause. */}
      {etat.valide ? (
        <p className="text-sm">{t('complet')}</p>
      ) : (
        <ul className="text-destructive space-y-1 text-sm" role="alert">
          {etat.trous.map((plage) => (
            <li key={`trou-${String(plage.scoreMin)}`}>
              {t('trou', { min: pourCent(plage.scoreMin), max: pourCent(plage.scoreMax) })}
            </li>
          ))}
          {etat.recouvrements.map((plage) => (
            <li key={`recouvrement-${String(plage.scoreMin)}`}>
              {t('recouvrement', { min: pourCent(plage.scoreMin), max: pourCent(plage.scoreMax) })}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * La couverture de l'échelle, dessinée.
 *
 * Purement décorative — `aria-hidden` — parce que la liste au-dessous porte
 * la même information en toutes lettres. Elle ne tient à **aucune couleur
 * seule** : une tranche porte son multiplicateur en clair.
 */
function Couverture({
  tranches,
}: {
  tranches: readonly TrancheMultiplicateur[];
}): React.JSX.Element {
  const triees = [...tranches].sort((a, b) => a.scoreMin - b.scoreMin);

  return (
    <div aria-hidden className="border-border flex h-6 w-full overflow-hidden rounded border">
      {triees.map((tranche, index) => (
        <div
          key={`${String(index)}`}
          className="bg-primary/20 border-border flex items-center justify-center border-r text-xs"
          style={{
            width: `${String(
              (Math.max(0, tranche.scoreMax - tranche.scoreMin) / CENTIEMES_DE_POUR_CENT) * 100,
            )}%`,
          }}
        >
          {formatNumber(tranche.multiplicateur / MULTIPLICATEUR_UNITE, 2)}
        </div>
      ))}
    </div>
  );
}

function pourCent(centiemes: number): string {
  return formatNumber(centiemes / 100);
}
