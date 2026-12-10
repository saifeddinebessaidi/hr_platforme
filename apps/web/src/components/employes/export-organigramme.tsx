'use client';

import {
  PROFONDEUR_ARBRE_MAX,
  type ApercuExportOrganigramme,
  type FormatExportOrganigramme,
  type MiseEnPageExport,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, RESEAU, apiBlob, apiFetch, enregistrerSous } from '@/lib/api';
import { DPI_IMPRESSION, svgVersPng } from './export-png';

/** Ce que l'utilisateur choisit ; le PNG passe par le SVG du serveur. */
type FormatEcran = 'PDF' | 'PNG';

const CLASSE_SELECT = 'border-input bg-background h-10 w-full rounded-md border px-3 text-sm';

/**
 * Export de l'organigramme (`HRP-128`).
 *
 * `CA-2` — le périmètre se choisit : l'arbre complet, ou la **branche
 * affichée** quand l'écran est enraciné sur une personne (`HRP-052`), et
 * une profondeur maximale qui se combine aux deux. `CA-3` — l'aperçu est
 * demandé au **serveur**, qui compte sous la même portée que le fichier : le
 * nombre annoncé est celui du fichier, et l'avertissement de densité
 * précède le téléchargement au lieu de le suivre.
 */
export function ExportOrganigramme({ racine }: { racine: string | null }): React.JSX.Element {
  const t = useTranslations('organigramme.export');
  const tErreurs = useTranslations('erreurs');
  const [ouvert, setOuvert] = React.useState(false);
  const [format, setFormat] = React.useState<FormatEcran>('PDF');
  // La branche affichée change avec l'écran : proposée par défaut quand il
  // y en a une, jamais retenue quand il n'y en a plus — dérivée, pas
  // synchronisée par un effet.
  const [choixBranche, setBranche] = React.useState(true);
  const branche = racine !== null && choixBranche;
  const [profondeur, setProfondeur] = React.useState('');
  const [miseEnPage, setMiseEnPage] = React.useState<MiseEnPageExport>('PAGINEE');
  const [lu, setLu] = React.useState<{ requete: string; apercu: ApercuExportOrganigramme } | null>(
    null,
  );
  const [enCours, setEnCours] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [dpiReduit, setDpiReduit] = React.useState<number | null>(null);

  const profondeurNombre = Number.parseInt(profondeur, 10);
  const requete = React.useMemo(() => {
    const parametres = new URLSearchParams();
    const formatServeur: FormatExportOrganigramme = format === 'PDF' ? 'PDF' : 'SVG';
    parametres.set('format', formatServeur);
    if (format === 'PDF') parametres.set('miseEnPage', miseEnPage);
    if (branche && racine) parametres.set('racine', racine);
    if (Number.isInteger(profondeurNombre) && profondeurNombre >= 1) {
      parametres.set('profondeur', String(Math.min(profondeurNombre, PROFONDEUR_ARBRE_MAX)));
    }
    return parametres.toString();
  }, [format, miseEnPage, branche, racine, profondeurNombre]);

  React.useEffect(() => {
    if (!ouvert) return;
    const controleur = new AbortController();
    apiFetch<ApercuExportOrganigramme>(`/organigramme/apercu-export?${requete}`, {
      signal: controleur.signal,
    })
      .then((apercu) => setLu({ requete, apercu }))
      .catch((cause: unknown) => {
        if (controleur.signal.aborted) return;
        setErreur(messageDErreur(cause, tErreurs));
      });
    return () => controleur.abort();
  }, [ouvert, requete, tErreurs]);

  // Un aperçu ne vaut que pour la requête qui l'a produit : pendant qu'on
  // change d'option, l'écran dit « calcul » plutôt qu'un chiffre périmé.
  const apercu = lu?.requete === requete ? lu.apercu : null;

  async function exporter(): Promise<void> {
    setEnCours(true);
    setErreur(null);
    setDpiReduit(null);
    const jour = new Date().toISOString().slice(0, 10);
    try {
      const contenu = await apiBlob(`/organigramme/export?${requete}`);
      if (format === 'PDF') {
        enregistrerSous(contenu, `organigramme-${jour}.pdf`);
      } else {
        const { png, dpi } = await svgVersPng(await contenu.text());
        if (dpi < DPI_IMPRESSION) setDpiReduit(dpi);
        enregistrerSous(png, `organigramme-${jour}.png`);
      }
    } catch (cause) {
      setErreur(messageDErreur(cause, tErreurs));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOuvert(true)}>
        {t('ouvrir')}
      </Button>
      <Dialog open={ouvert} onOpenChange={setOuvert}>
        <DialogContent closeLabel={t('fermer')}>
          <DialogHeader>
            <DialogTitle>{t('titre')}</DialogTitle>
            <DialogDescription>{t('description')}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('format')}</legend>
              {(['PDF', 'PNG'] as const).map((valeur) => (
                <label key={valeur} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="export-format"
                    checked={format === valeur}
                    onChange={() => setFormat(valeur)}
                  />
                  {t(`formats.${valeur.toLowerCase()}`)}
                </label>
              ))}
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('perimetre')}</legend>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="export-perimetre"
                  checked={!branche}
                  onChange={() => setBranche(false)}
                />
                {t('complet')}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="export-perimetre"
                  checked={branche}
                  disabled={racine === null}
                  aria-describedby={racine === null ? 'export-branche-aide' : undefined}
                  onChange={() => setBranche(true)}
                />
                {t('branche')}
              </label>
              {racine === null ? (
                <p id="export-branche-aide" className="text-muted-foreground text-xs">
                  {t('brancheAide')}
                </p>
              ) : null}
            </fieldset>

            <div className="space-y-1">
              <Label htmlFor="export-profondeur">{t('profondeur')}</Label>
              <Input
                id="export-profondeur"
                type="number"
                inputMode="numeric"
                min={1}
                max={PROFONDEUR_ARBRE_MAX}
                value={profondeur}
                aria-describedby="export-profondeur-aide"
                onChange={(evenement) => setProfondeur(evenement.target.value)}
              />
              <p id="export-profondeur-aide" className="text-muted-foreground text-xs">
                {t('profondeurAide')}
              </p>
            </div>

            {format === 'PDF' ? (
              <div className="space-y-1">
                <Label htmlFor="export-mise-en-page">{t('miseEnPage')}</Label>
                <select
                  id="export-mise-en-page"
                  className={CLASSE_SELECT}
                  value={miseEnPage}
                  onChange={(evenement) =>
                    setMiseEnPage(evenement.target.value as MiseEnPageExport)
                  }
                >
                  <option value="PAGINEE">{t('misesEnPage.paginee')}</option>
                  <option value="PAGE_UNIQUE">{t('misesEnPage.page_unique')}</option>
                </select>
              </div>
            ) : (
              <p className="text-muted-foreground text-xs">
                {t('pngAide', { dpi: DPI_IMPRESSION })}
              </p>
            )}

            <p aria-live="polite" className="text-sm">
              {apercu === null
                ? t('apercuEnCours')
                : t('apercu', { personnes: apercu.personnes, pages: apercu.pages })}
            </p>

            {/* `CA-3` — avertir et proposer de restreindre, sans interdire. */}
            {apercu?.densiteExcessive ? (
              <p
                role="alert"
                className="bg-warning-surface text-warning-on-surface border-warning/40 rounded-md border px-3 py-2 text-sm"
              >
                {t('densite', { personnes: apercu.personnes, seuil: apercu.seuil })}
              </p>
            ) : null}

            {dpiReduit !== null ? (
              <p role="status" className="text-sm">
                {t('dpiReduit', { dpi: dpiReduit })}
              </p>
            ) : null}

            {erreur !== null ? (
              <p
                role="alert"
                className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
              >
                {erreur}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOuvert(false)}>
              {t('annuler')}
            </Button>
            <Button
              type="button"
              disabled={enCours || apercu === null || apercu.personnes === 0}
              onClick={() => void exporter()}
            >
              {enCours ? t('enCours') : t('telecharger')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function messageDErreur(cause: unknown, tErreurs: (cle: string) => string): string {
  const code = cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR';
  return tErreurs(code === RESEAU ? 'RESEAU' : code);
}
