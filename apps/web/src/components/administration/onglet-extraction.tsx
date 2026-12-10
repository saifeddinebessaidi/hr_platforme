'use client';

import type { PolitiqueExtraction } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { messageDeRefus } from '@/components/competences/competences-employe';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/**
 * Activation de l'extraction assistée (`HRP-130`, `CA-5`, `CA-6`).
 *
 * **Fermée par défaut** : une entreprise qui n'a rien décidé n'envoie rien.
 * Activer demande d'avoir lu **ce que le fournisseur fait du texte** — où il
 * l'héberge, combien de temps il le garde, s'il quitte le poste — et la case
 * n'est jamais cochée d'avance ; c'est le serveur qui l'exige (`HRP-087`).
 */
export function OngletExtraction({
  peutConfigurer,
  chemin = '/competences/extraction/politique',
  espace = 'extraction',
}: {
  peutConfigurer: boolean;
  /**
   * `HRP-131` — le même écran règle les synthèses de rapports : deux usages
   * d'IA, une seule façon de lire un fournisseur et d'en accepter les
   * conditions. Deux écrans auraient fini par ne pas montrer les mêmes champs.
   */
  chemin?: string;
  espace?: 'extraction' | 'synthese';
}): React.JSX.Element {
  const t = useTranslations(`confidentialite.${espace}`);
  const tc = useTranslations('competences');
  const [version, setVersion] = React.useState(0);
  const politique = useRessource<PolitiqueExtraction>(chemin, version);
  const [accepte, setAccepte] = React.useState(false);
  const [refus, setRefus] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  if (politique.erreur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('erreurChargement')}
      </p>
    );
  }
  const p = politique.valeur;
  if (!p) return <p className="text-muted-foreground text-sm">{t('chargement')}</p>;
  const f = p.fournisseur;

  const enregistrer = async (active: boolean): Promise<void> => {
    setEnCours(true);
    setRefus(null);
    try {
      await apiFetch(chemin, {
        method: 'PUT',
        body: active ? { active, fournisseur: f.code, conditionsAcceptees: true } : { active },
      });
      setAccepte(false);
      setVersion((v) => v + 1);
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, tc));
    } finally {
      setEnCours(false);
    }
  };

  return (
    <section className="space-y-4" aria-labelledby={`${espace}-politique-titre`}>
      <header className="space-y-1">
        <h2 id={`${espace}-politique-titre`} className="text-lg font-semibold">
          {t('titre')}
        </h2>
        <p className="text-muted-foreground text-sm">{t('aide')}</p>
      </header>

      <p role="status" className="text-sm font-semibold">
        {p.active
          ? t('active', {
              nom: p.activeeParNom ?? '—',
              date: p.activeeLe ? formatDateTime(p.activeeLe) : '—',
            })
          : p.conditionsARenouveler
            ? t('aRenouveler')
            : t('inactive')}
      </p>

      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="font-semibold">{t('fournisseur.nom')}</dt>
        <dd>{f.nom}</dd>
        <dt className="font-semibold">{t('fournisseur.hebergement')}</dt>
        <dd>
          {f.hebergement}
          {f.region ? ` — ${f.region}` : ''}
        </dd>
        <dt className="font-semibold">{t('fournisseur.conservation')}</dt>
        <dd>{f.conservation}</dd>
        <dt className="font-semibold">{t('fournisseur.transmission')}</dt>
        <dd>{f.transmissionExterne ? t('fournisseur.externe') : t('fournisseur.locale')}</dd>
        <dt className="font-semibold">{t('fournisseur.modele')}</dt>
        <dd>{f.modele ?? t('fournisseur.sansModele')}</dd>
      </dl>
      <p className="text-muted-foreground text-xs">{t('minimisation')}</p>

      {!peutConfigurer ? (
        <p className="text-muted-foreground text-sm">{t('lectureSeule')}</p>
      ) : p.active ? (
        <Button
          type="button"
          variant="outline"
          disabled={enCours}
          onClick={() => void enregistrer(false)}
        >
          {t('desactiver')}
        </Button>
      ) : (
        <div className="space-y-3">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={accepte}
              onChange={(e) => setAccepte(e.target.checked)}
              className="mt-1"
            />
            <span>{t('accepter', { nom: f.nom })}</span>
          </label>
          <Button
            type="button"
            disabled={enCours || !accepte}
            onClick={() => void enregistrer(true)}
          >
            {t('activer')}
          </Button>
        </div>
      )}
      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}
    </section>
  );
}
