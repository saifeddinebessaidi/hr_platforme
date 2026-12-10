'use client';

import {
  COLONNES_IMPORT,
  rapportCsv,
  type Correspondance,
  type CorrespondanceEnregistree,
  type ErreurLigne,
  type RapportImport,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, apiFetch } from '@/lib/api';

/**
 * Import en masse des employés (HRP-047).
 *
 * **Deux étapes, et jamais une seule.** Le fichier est d'abord analysé —
 * l'écran montre la correspondance retenue et le rapport ligne par ligne —,
 * puis l'import se confirme. C'est `TST-030` traduit en interface : tant
 * qu'une erreur subsiste, le bouton d'import n'existe pas, et rien ne peut
 * être écrit à moitié.
 *
 * L'écran ne valide rien lui-même : il montre ce que le serveur a répondu.
 * Une validation recopiée ici dirait un jour autre chose que lui.
 */

interface Analyse {
  rapport: RapportImport;
  entetes: string[];
  correspondance: Correspondance;
}

type Etape = 'fichier' | 'rapport' | 'termine';

export function ImportEmployes(): React.JSX.Element {
  const t = useTranslations('import');
  const tErreurs = useTranslations('erreurs');

  const [etape, setEtape] = React.useState<Etape>('fichier');
  const [nomFichier, setNomFichier] = React.useState('');
  const [contenu, setContenu] = React.useState('');
  const [analyse, setAnalyse] = React.useState<Analyse | null>(null);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);
  const [inviter, setInviter] = React.useState(false);
  const [surConflit, setSurConflit] = React.useState<'IGNORER' | 'METTRE_A_JOUR'>('IGNORER');
  const [resultat, setResultat] = React.useState<{ crees: number; invitations: number } | null>(
    null,
  );

  async function choisirLeFichier(fichier: File): Promise<void> {
    setErreur(null);
    setNomFichier(fichier.name);

    // Lu en base64 : le contenu voyage dans le corps JSON, faute de pouvoir
    // installer un analyseur `multipart` hors ligne (`HRP-045`).
    const octets = new Uint8Array(await fichier.arrayBuffer());
    let binaire = '';
    for (const octet of octets) binaire += String.fromCharCode(octet);
    setContenu(btoa(binaire));
  }

  async function analyser(correspondance?: Correspondance): Promise<void> {
    setEnCours(true);
    setErreur(null);
    try {
      const reponse = await apiFetch<Analyse>('/imports/employes/analyse', {
        method: 'POST',
        body: { nomFichier, contenuBase64: contenu, ...(correspondance ? { correspondance } : {}) },
      });
      setAnalyse(reponse);
      setEtape('rapport');
    } catch (cause) {
      setErreur(tErreurs(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR'));
    } finally {
      setEnCours(false);
    }
  }

  async function importer(): Promise<void> {
    if (!analyse) return;
    setEnCours(true);
    setErreur(null);
    try {
      const reponse = await apiFetch<{ crees: number; invitations: number }>('/imports/employes', {
        method: 'POST',
        body: {
          nomFichier,
          contenuBase64: contenu,
          correspondance: analyse.correspondance,
          options: { inviter, surConflit, creerLesReferences: false },
        },
      });
      setResultat(reponse);
      setEtape('termine');
    } catch (cause) {
      setErreur(tErreurs(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR'));
    } finally {
      setEnCours(false);
    }
  }

  async function enregistrerLaCorrespondance(): Promise<void> {
    if (!analyse) return;
    try {
      await apiFetch<CorrespondanceEnregistree>('/imports/employes/correspondance', {
        method: 'PUT',
        body: { correspondance: analyse.correspondance },
      });
    } catch {
      setErreur(tErreurs('INTERNAL_ERROR'));
    }
  }

  function associer(champ: string, index: string): void {
    if (!analyse) return;
    const suivante = { ...analyse.correspondance };
    if (index === '') delete suivante[champ];
    else suivante[champ] = Number(index);
    setAnalyse({ ...analyse, correspondance: suivante });
  }

  function telechargerLeRapport(): void {
    if (!analyse) return;
    const contenuCsv = rapportCsv(analyse.rapport.erreurs);
    const url = URL.createObjectURL(new Blob([contenuCsv], { type: 'text/csv;charset=utf-8' }));
    const lien = document.createElement('a');
    lien.href = url;
    lien.download = 'rapport-import.csv';
    document.body.appendChild(lien);
    lien.click();
    lien.remove();
    URL.revokeObjectURL(url);
  }

  const pret = analyse !== null && analyse.rapport.erreurs.length === 0 && analyse.rapport.lues > 0;

  return (
    <div className="space-y-6">
      {erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreur}
        </p>
      ) : null}

      {etape === 'fichier' ? (
        <section className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="import-fichier">{t('fichier')}</Label>
            <Input
              id="import-fichier"
              type="file"
              accept=".csv,text/csv"
              onChange={(evenement) => {
                const fichier = evenement.target.files?.[0];
                if (fichier) void choisirLeFichier(fichier);
              }}
            />
            <p className="text-muted-foreground text-xs">{t('formats')}</p>
          </div>

          <Button
            type="button"
            disabled={contenu === '' || enCours}
            onClick={() => void analyser()}
          >
            {t('analyser')}
          </Button>
        </section>
      ) : null}

      {etape === 'rapport' && analyse ? (
        <section className="space-y-6">
          {/* `CA-5` — la correspondance se corrige à la main, et se retient. */}
          <div className="space-y-3">
            <h2 className="text-lg font-semibold">{t('correspondance.titre')}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {COLONNES_IMPORT.map((colonne) => (
                <div key={colonne.champ} className="space-y-1.5">
                  <Label htmlFor={`colonne-${colonne.champ}`}>
                    {t(`champs.${colonne.champ.toLowerCase()}`)}
                    {colonne.obligatoire ? (
                      <span className="text-destructive ml-1" aria-hidden="true">
                        *
                      </span>
                    ) : null}
                  </Label>
                  <select
                    id={`colonne-${colonne.champ}`}
                    className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm"
                    value={String(analyse.correspondance[colonne.champ] ?? '')}
                    onChange={(evenement) => associer(colonne.champ, evenement.target.value)}
                  >
                    <option value="">{t('correspondance.aucune')}</option>
                    {analyse.entetes.map((entete, index) => (
                      <option key={entete} value={index}>
                        {entete}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={enCours}
                onClick={() => void analyser(analyse.correspondance)}
              >
                {t('correspondance.revalider')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void enregistrerLaCorrespondance()}
              >
                {t('correspondance.enregistrer')}
              </Button>
            </div>
          </div>

          <RapportLignes rapport={analyse.rapport} onTelecharger={telechargerLeRapport} />

          {pret ? (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={inviter}
                  onChange={(evenement) => setInviter(evenement.target.checked)}
                />
                {t('options.inviter')}
              </label>

              {analyse.rapport.conflits.length > 0 ? (
                <div className="space-y-1.5">
                  <Label htmlFor="import-conflit">{t('options.conflit')}</Label>
                  <select
                    id="import-conflit"
                    className="border-input bg-background h-10 rounded-md border px-3 text-sm"
                    value={surConflit}
                    onChange={(evenement) =>
                      setSurConflit(evenement.target.value as 'IGNORER' | 'METTRE_A_JOUR')
                    }
                  >
                    <option value="IGNORER">{t('options.ignorer')}</option>
                    <option value="METTRE_A_JOUR">{t('options.mettreAJour')}</option>
                  </select>
                </div>
              ) : null}

              <Button type="button" disabled={enCours} onClick={() => void importer()}>
                {t('importer', { nombre: analyse.rapport.valides })}
              </Button>
            </div>
          ) : (
            // Tant qu'une erreur subsiste, le bouton d'import **n'existe
            // pas** : c'est `TST-030` traduit en interface.
            <p
              role="note"
              className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm"
            >
              {t('corrigerDabord')}
            </p>
          )}
        </section>
      ) : null}

      {etape === 'termine' && resultat ? (
        <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm">
          {t('termine', { crees: resultat.crees, invitations: resultat.invitations })}
        </p>
      ) : null}
    </div>
  );
}

/** Le rapport ligne par ligne (`CA-1`). */
function RapportLignes({
  rapport,
  onTelecharger,
}: {
  rapport: RapportImport;
  onTelecharger: () => void;
}): React.JSX.Element {
  const t = useTranslations('import');

  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">{t('rapport.titre')}</h2>
      <p className="text-sm">
        {t('rapport.resume', { lues: rapport.lues, valides: rapport.valides })}
      </p>

      {rapport.conflits.length > 0 ? (
        <p role="note" className="text-sm">
          {t('rapport.conflits', { nombre: rapport.conflits.length })}
        </p>
      ) : null}

      {rapport.erreurs.length === 0 ? (
        <p className="text-sm">{t('rapport.aucuneErreur')}</p>
      ) : (
        <>
          <ul className="space-y-1 text-sm">
            {rapport.erreurs.slice(0, 50).map((erreur, index) => (
              <li key={`${String(erreur.ligne)}-${erreur.champ}-${String(index)}`}>
                {t('rapport.erreur', {
                  ligne: erreur.ligne,
                  champ: erreur.champ || '—',
                  regle: t(`refus.${cleDeRefus(erreur)}`),
                })}
              </li>
            ))}
          </ul>
          {rapport.erreurs.length > 50 ? (
            <p className="text-muted-foreground text-xs">
              {t('rapport.etAutres', { nombre: rapport.erreurs.length - 50 })}
            </p>
          ) : null}
          {/*
            Téléchargeable : lire deux cents refus à l'écran, les uns après
            les autres, n'est pas un travail qu'on demande à quelqu'un.
          */}
          <Button type="button" variant="outline" onClick={onTelecharger}>
            {t('rapport.telecharger')}
          </Button>
        </>
      )}
    </div>
  );
}

/** Code de refus → clé de traduction. */
function cleDeRefus(erreur: ErreurLigne): string {
  return erreur.regle
    .replace('import-', '')
    .replace(/-([a-z])/g, (_, lettre: string) => lettre.toUpperCase());
}
