'use client';

import {
  valeurLisible,
  type FaitTransmis,
  type SelecteurTableauDeBord,
  type SyntheseRapport,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDateTime, dateFr } from '@/lib/format';

/**
 * Synthèse écrite des indicateurs (`HRP-131`).
 *
 * **La mention est permanente** (`CA-5`) : rendue au-dessus du bouton comme
 * au-dessus du texte, ni repliable ni fermable — un avertissement qu'on peut
 * fermer est un avertissement qu'on ferme (`HRP-111`).
 *
 * **Chaque phrase porte ses sources** (`CA-2`) : l'indicateur, sa valeur —
 * lue dans la charge transmise et non dans le texte du rédacteur — et un
 * lien vers sa carte. Le lecteur vérifie sans recompter.
 *
 * **La génération est un geste** et non un chargement : une synthèse laisse
 * une trace (`CA-8`), et en produire une à chaque changement de filtre
 * remplirait le journal de lectures que personne n'a demandées.
 */
export function SyntheseRapports({
  porte,
  selecteur,
}: {
  porte: string;
  selecteur: SelecteurTableauDeBord;
}): React.JSX.Element {
  const t = useTranslations('rapports.synthese');
  const [synthese, setSynthese] = React.useState<SyntheseRapport | null>(null);
  const [refus, setRefus] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const generer = async (): Promise<void> => {
    setEnCours(true);
    setRefus(null);
    try {
      setSynthese(
        await apiFetch<SyntheseRapport>(`${porte}/synthese`, { method: 'POST', body: selecteur }),
      );
    } catch (cause: unknown) {
      const regle = cause instanceof ApiError ? cause.details?.[0]?.rule : undefined;
      setRefus(
        regle === 'synthese-desactivee'
          ? t('refus.desactivee')
          : regle === 'synthese-conditions-a-renouveler'
            ? t('refus.conditionsARenouveler')
            : t('refus.inattendu'),
      );
    } finally {
      setEnCours(false);
    }
  };

  return (
    <section
      aria-labelledby="synthese-titre"
      className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="synthese-titre" className="text-base font-semibold">
          {t('titre')}
        </h2>
        <Button type="button" variant="outline" disabled={enCours} onClick={() => void generer()}>
          {enCours ? t('enCours') : synthese ? t('regenerer') : t('generer')}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs" role="note">
        {t('mention')}
      </p>

      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}

      {synthese ? <Contenu synthese={synthese} /> : null}
    </section>
  );
}

function Contenu({ synthese }: { synthese: SyntheseRapport }): React.JSX.Element {
  const t = useTranslations('rapports.synthese');
  const parRef = new Map(synthese.sources.map((fait) => [fait.ref, fait]));

  return (
    <div className="space-y-3" aria-live="polite">
      <p className="text-muted-foreground text-xs">
        {t('generee', {
          fournisseur: synthese.fournisseur,
          date: formatDateTime(synthese.genereeLe),
          debut: dateFr(synthese.periode.debut),
          fin: dateFr(synthese.periode.fin),
        })}
        {synthese.porte === 'EQUIPE' ? ` · ${t('porteEquipe')}` : ''}
        {synthese.perimetre.departement ? ` · ${synthese.perimetre.departement.nom}` : ''}
        {synthese.perimetre.site ? ` · ${synthese.perimetre.site.nom}` : ''}
      </p>

      {synthese.statut === 'ECHEC' ? (
        <p role="status" className="text-sm">
          {t(`echec.${(synthese.motifEchec ?? 'FOURNISSEUR_INDISPONIBLE').toLowerCase()}`)}
        </p>
      ) : (
        <ul className="space-y-2 text-sm">
          {synthese.phrases.map((phrase, index) => (
            <li key={index} className="space-y-1">
              <p>{phrase.texte}</p>
              <p className="flex flex-wrap gap-1" aria-label={t('sourcesDeLaPhrase')}>
                {phrase.references.map((ref) => {
                  const fait = parRef.get(ref);
                  return fait ? <Reference key={ref} fait={fait} /> : null;
                })}
              </p>
            </li>
          ))}
        </ul>
      )}

      {synthese.phrasesEcartees > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t('phrasesEcartees', { nombre: synthese.phrasesEcartees })}
        </p>
      ) : null}

      {synthese.exclus.length > 0 || synthese.lignesExclues > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t('exclus', {
            liste: synthese.exclus
              .map((exclu) => `${exclu.libelle} (${t(`motifs.${exclu.motif.toLowerCase()}`)})`)
              .join(', '),
            lignes: synthese.lignesExclues,
          })}
        </p>
      ) : null}

      {/* `CA-3` — la charge telle que transmise, inspectable. */}
      <details className="text-xs">
        <summary className="cursor-pointer">
          {t('donneesTransmises', { nombre: synthese.sources.length })}
        </summary>
        <table className="mt-2 w-full">
          <caption className="sr-only">{t('donneesTransmisesLegende')}</caption>
          <thead>
            <tr className="text-muted-foreground text-left">
              <th scope="col" className="pr-2 font-medium">
                {t('colonnes.ref')}
              </th>
              <th scope="col" className="pr-2 font-medium">
                {t('colonnes.indicateur')}
              </th>
              <th scope="col" className="font-medium">
                {t('colonnes.valeur')}
              </th>
            </tr>
          </thead>
          <tbody>
            {synthese.sources.map((fait) => (
              <tr key={fait.ref} className="border-border border-t">
                <td className="pr-2 font-mono">{fait.ref}</td>
                <td className="pr-2">
                  {fait.libelle}
                  {fait.ligne ? ` — ${fait.ligne}` : ''}
                </td>
                <td>{valeurLisible(fait.valeur, fait.unite)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function Reference({ fait }: { fait: FaitTransmis }): React.JSX.Element {
  const t = useTranslations('rapports.synthese');
  const valeur = valeurLisible(fait.valeur, fait.unite);
  return (
    <a
      href={`#indicateur-${fait.code}`}
      className="bg-muted hover:bg-muted/70 rounded px-2 py-0.5 text-xs underline-offset-2 hover:underline"
      aria-label={t('reference', {
        ref: fait.ref,
        indicateur: fait.ligne ? `${fait.libelle} — ${fait.ligne}` : fait.libelle,
        valeur,
      })}
    >
      <span className="font-mono">{fait.ref}</span> · {fait.libelle}
      {fait.ligne ? ` — ${fait.ligne}` : ''} : {valeur}
    </a>
  );
}
