'use client';

import {
  COLONNES_IMPORT,
  champsManquants,
  importable,
  modeleImportCsv,
  rapportCsv,
  type Correspondance,
  type CorrespondanceEnregistree,
  type DepartementFiche,
  type EquipeFiche,
  type ErreurLigne,
  type EtatLigne,
  type GradeFiche,
  type LigneApercu,
  type RapportImport,
  type RoleRhFiche,
  type SiteFiche,
} from '@hrp/shared';
import { Check, Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe } from '@/components/common/ressources';
import { Badge, type TonBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiError, apiFetch } from '@/lib/api';
import { enBase64 } from '@/lib/fichier';
import { dateFr } from '@/lib/format';
import { cn } from '@/lib/utils';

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
  apercu: LigneApercu[];
}

interface Resultat {
  crees: number;
  invitations: number;
  managersAttendus: number;
  rattaches: number;
}

const ETAPES = ['fichier', 'verification', 'termine'] as const;
type Etape = (typeof ETAPES)[number];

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
  const [resultat, setResultat] = React.useState<Resultat | null>(null);
  const [correspondanceOuverte, setCorrespondanceOuverte] = React.useState(false);

  async function choisirLeFichier(fichier: File): Promise<void> {
    setErreur(null);
    setNomFichier(fichier.name);

    setContenu(await enBase64(fichier));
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
      if (champsManquants(reponse.correspondance).length > 0) setCorrespondanceOuverte(true);
      setEtape('verification');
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
      const reponse = await apiFetch<Resultat>('/imports/employes', {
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
    telechargerCsv('rapport-import.csv', rapportCsv(analyse.rapport.erreurs));
  }

  function recommencer(): void {
    setAnalyse(null);
    setContenu('');
    setNomFichier('');
    setErreur(null);
    setCorrespondanceOuverte(false);
    setEtape('fichier');
  }

  const pret = analyse !== null && importable(analyse.rapport);
  // Une fiche ignorée n'est pas un employé importé.
  const aImporter = analyse
    ? analyse.rapport.valides - (surConflit === 'IGNORER' ? analyse.rapport.conflits.length : 0)
    : 0;
  const autreFichier = (
    <Button type="button" variant="outline" disabled={enCours} onClick={recommencer}>
      {t('autreFichier')}
    </Button>
  );

  return (
    <div className="space-y-6">
      <Etapes courante={etape} />

      {erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreur}
        </p>
      ) : null}

      {etape === 'fichier' ? (
        <section className="space-y-6">
          <ModeleImport />

          <div className="space-y-1.5">
            <Label htmlFor="import-fichier">{t('fichier')}</Label>
            <Input
              id="import-fichier"
              type="file"
              accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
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

      {etape === 'verification' && analyse ? (
        <section className="space-y-6">
          <VerificationLignes analyse={analyse} onTelecharger={telechargerLeRapport} />

          {/*
            `CA-5` — la correspondance se corrige à la main, et se retient.
            Repliée quand elle convient, ouverte dès qu'une colonne manque.
          */}
          <details
            className="border-border-soft bg-card shadow-card rounded-xl border p-4"
            open={correspondanceOuverte}
            onToggle={(evenement) => setCorrespondanceOuverte(evenement.currentTarget.open)}
          >
            <summary className="cursor-pointer text-sm font-medium">
              {t('correspondance.titre')}
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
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
                  <Select
                    id={`colonne-${colonne.champ}`}
                    value={String(analyse.correspondance[colonne.champ] ?? '')}
                    onChange={(evenement) => associer(colonne.champ, evenement.target.value)}
                  >
                    <option value="">{t('correspondance.aucune')}</option>
                    {analyse.entetes.map((entete, index) => (
                      <option key={entete} value={index}>
                        {entete}
                      </option>
                    ))}
                  </Select>
                </div>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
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
          </details>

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
                  <Select
                    id="import-conflit"
                    className="w-auto"
                    value={surConflit}
                    onChange={(evenement) =>
                      setSurConflit(evenement.target.value as 'IGNORER' | 'METTRE_A_JOUR')
                    }
                  >
                    <option value="IGNORER">{t('options.ignorer')}</option>
                    <option value="METTRE_A_JOUR">{t('options.mettreAJour')}</option>
                  </Select>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={enCours || aImporter === 0}
                  onClick={() => void importer()}
                >
                  {t('importer', { nombre: aImporter })}
                </Button>
                {autreFichier}
              </div>
            </div>
          ) : (
            // Tant qu'une erreur subsiste, le bouton d'import **n'existe
            // pas** : c'est `TST-030` traduit en interface.
            <div className="space-y-3">
              <p
                role="note"
                className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm"
              >
                {t('corrigerDabord')}
              </p>
              {autreFichier}
            </div>
          )}
        </section>
      ) : null}

      {etape === 'termine' && resultat ? (
        <div
          role="status"
          className="border-border bg-muted/40 space-y-1 rounded-md border px-3 py-2 text-sm"
        >
          <p>{t('termine', { crees: resultat.crees, invitations: resultat.invitations })}</p>
          {resultat.managersAttendus > 0 ? (
            <p>{t('termineAttendus', { nombre: resultat.managersAttendus })}</p>
          ) : null}
          {resultat.rattaches > 0 ? (
            <p>{t('termineRattaches', { nombre: resultat.rattaches })}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Le modèle à remplir, et ce que chaque colonne attend. Les valeurs admises
 * sont celles de l'entreprise : un département écrit autrement serait refusé.
 */
function ModeleImport(): React.JSX.Element {
  const t = useTranslations('import');
  const departements = useListe<DepartementFiche>('/departements', 0);
  const equipes = useListe<EquipeFiche>('/equipes', 0);
  const roles = useListe<RoleRhFiche>('/roles-rh', 0);
  const grades = useListe<GradeFiche>('/grades', 0);
  const sites = useListe<SiteFiche>('/sites', 0);

  const listes: Readonly<Record<string, readonly { nom: string }[]>> = {
    departement: departements.items,
    equipe: equipes.items,
    poste: roles.items,
    grade: grades.items,
    site: sites.items,
  };

  function telecharger(): void {
    // Une ligne d'exemple cohérente : le rôle décide de l'équipe, qui décide
    // du département.
    const role = roles.items[0];
    const equipe = role
      ? equipes.items.find((ligne) => ligne.id === role.equipeId)
      : equipes.items[0];
    const departement = equipe
      ? departements.items.find((ligne) => ligne.id === equipe.departementId)
      : departements.items[0];
    telechargerCsv(
      'modele-import-employes.csv',
      modeleImportCsv(
        {
          departement: departement?.nom,
          equipe: equipe?.nom,
          poste: role?.nom,
          grade: grades.items[0]?.nom,
          site: sites.items[0]?.nom,
        },
        new Date().toISOString().slice(0, 10),
      ),
    );
  }

  return (
    <div className="border-border-soft bg-card shadow-card space-y-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl space-y-1">
          <h2 className="font-semibold">{t('modele.titre')}</h2>
          <p className="text-muted-foreground text-sm">{t('modele.description')}</p>
        </div>
        <Button type="button" variant="outline" onClick={telecharger}>
          <Download aria-hidden="true" />
          {t('modele.telecharger')}
        </Button>
      </div>

      <details>
        <summary className="cursor-pointer text-sm font-medium">{t('modele.colonnes')}</summary>
        <div className="relative mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground text-xs">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">
                  {t('modele.colonne')}
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  {t('modele.presence')}
                </th>
                <th scope="col" className="py-2 font-medium">
                  {t('modele.attendu')}
                </th>
              </tr>
            </thead>
            <tbody>
              {COLONNES_IMPORT.map(({ champ, obligatoire }) => (
                <tr key={champ} className="border-border-soft border-t align-top">
                  <th scope="row" className="py-2 pr-4 font-medium whitespace-nowrap">
                    {t(`champs.${champ.toLowerCase()}`)}
                  </th>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    {obligatoire ? t('modele.obligatoire') : t('modele.facultative')}
                  </td>
                  <td className="text-muted-foreground py-2">
                    {t(`modele.aides.${champ.toLowerCase()}`)}
                    {(listes[champ] ?? []).length > 0
                      ? t('modele.valeurs', {
                          liste: (listes[champ] ?? []).map((ligne) => ligne.nom).join(', '),
                        })
                      : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function telechargerCsv(nom: string, contenu: string): void {
  const url = URL.createObjectURL(new Blob([contenu], { type: 'text/csv;charset=utf-8' }));
  const lien = document.createElement('a');
  lien.href = url;
  lien.download = nom;
  document.body.appendChild(lien);
  lien.click();
  lien.remove();
  URL.revokeObjectURL(url);
}

/** Où l'on en est : fichier, vérification, import. */
function Etapes({ courante }: { courante: Etape }): React.JSX.Element {
  const t = useTranslations('import.etapes');
  const rang = ETAPES.indexOf(courante);

  return (
    <ol aria-label={t('titre')} className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
      {ETAPES.map((etape, index) => (
        <li
          key={etape}
          aria-current={etape === courante ? 'step' : undefined}
          className={cn(
            'flex items-center gap-2',
            index === rang ? 'font-semibold' : 'text-muted-foreground',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'flex size-6 items-center justify-center rounded-full text-xs',
              index <= rang ? 'bg-primary text-primary-foreground' : 'bg-muted',
            )}
          >
            {index < rang ? <Check className="size-3.5" /> : index + 1}
          </span>
          {t(etape)}
        </li>
      ))}
    </ol>
  );
}

/** Lignes montrées d'un coup : un fichier peut en porter des milliers. */
const LIGNES_PAR_PAGE = 50;

const TON_ETAT: Record<EtatLigne, TonBadge> = {
  PRETE: 'succes',
  A_VERIFIER: 'alerte',
  ERREUR: 'refus',
};

const VALEUR_ABSENTE = '—';

const cleEtat = (etat: EtatLigne): string => etat.toLowerCase().replace('_', '');

/**
 * L'étape de vérification : chaque ligne du fichier, son état, et ce qui ne
 * va pas en clair (`CA-1`). Les états viennent du serveur.
 */
function VerificationLignes({
  analyse,
  onTelecharger,
}: {
  analyse: Analyse;
  onTelecharger: () => void;
}): React.JSX.Element {
  const t = useTranslations('import');
  const { rapport, apercu } = analyse;
  const [filtre, setFiltre] = React.useState<EtatLigne | null>(null);
  const [limite, setLimite] = React.useState(LIGNES_PAR_PAGE);

  const nombre = (etat: EtatLigne): number => apercu.filter((ligne) => ligne.etat === etat).length;
  const remarque = (constat: ErreurLigne): string => {
    const regle = t(`refus.${cleDeRefus(constat)}`);
    const liees = constat.lignesLiees
      ? ` ${t('verification.lignesLiees', { lignes: constat.lignesLiees.join(', ') })}`
      : '';
    if (constat.champ === '') return regle + liees;
    const champ = t(`champs.${constat.champ.toLowerCase()}`);
    return (
      (constat.valeur
        ? t('verification.detailValeur', { champ, valeur: constat.valeur, regle })
        : t('verification.detail', { champ, regle })) + liees
    );
  };

  const parLigne = new Map<number, string[]>();
  for (const constat of [...rapport.erreurs, ...rapport.avertissements]) {
    for (const ligne of new Set([constat.ligne, ...(constat.lignesLiees ?? [])])) {
      parLigne.set(ligne, [...(parLigne.get(ligne) ?? []), remarque(constat)]);
    }
  }
  const conflits = new Set(rapport.conflits.map((matricule) => matricule.toUpperCase()));
  // Fichier illisible, colonne absente, offre dépassée : rien à rattacher à une ligne.
  const connues = new Set(apercu.map((ligne) => ligne.ligne));
  const generales = rapport.erreurs.filter((constat) => !connues.has(constat.ligne));

  const visibles = apercu.filter((ligne) => filtre === null || ligne.etat === filtre);
  const aVerifier = nombre('A_VERIFIER');

  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">{t('verification.titre')}</h2>

      <p
        className={cn(
          'rounded-md px-3 py-2 text-sm',
          rapport.erreurs.length > 0
            ? 'bg-destructive-surface text-destructive-on-surface'
            : 'bg-success-surface text-success-on-surface',
        )}
      >
        {rapport.lues === 0 && rapport.erreurs.length === 0
          ? t('rapport.aucuneLigne')
          : rapport.erreurs.length > 0
            ? t('verification.bloque', { nombre: rapport.erreurs.length })
            : aVerifier > 0
              ? t('verification.pretAvecPoints', { nombre: aVerifier })
              : t('verification.pret')}
      </p>

      {generales.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {generales.map((constat) => (
            <li key={`${constat.regle}-${constat.champ}`}>{remarque(constat)}</li>
          ))}
        </ul>
      ) : null}

      {apercu.length > 0 ? (
        <>
          <div role="group" aria-label={t('verification.filtre')} className="flex flex-wrap gap-2">
            {([null, 'PRETE', 'A_VERIFIER', 'ERREUR'] as const).map((etat) => (
              <Button
                key={etat ?? 'tous'}
                type="button"
                size="sm"
                variant={filtre === etat ? 'default' : 'outline'}
                aria-pressed={filtre === etat}
                onClick={() => {
                  setFiltre(etat);
                  setLimite(LIGNES_PAR_PAGE);
                }}
              >
                {etat === null ? t('verification.tous') : t(`verification.etats.${cleEtat(etat)}`)}
                <span>{etat === null ? apercu.length : nombre(etat)}</span>
              </Button>
            ))}
          </div>

          <Table>
            <caption className="sr-only">{t('verification.legende')}</caption>
            <TableHeader>
              <TableRow>
                <TableHead>{t('verification.ligne')}</TableHead>
                <TableHead>{t('verification.etat')}</TableHead>
                <TableHead>{t('verification.employe')}</TableHead>
                <TableHead>{t('champs.poste')}</TableHead>
                <TableHead>{t('champs.manager')}</TableHead>
                <TableHead>{t('champs.dateembauche')}</TableHead>
                <TableHead>{t('verification.remarque')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibles.slice(0, limite).map((ligne) => (
                <TableRow key={ligne.ligne}>
                  <TableCell>{ligne.ligne}</TableCell>
                  <TableCell>
                    <Badge ton={TON_ETAT[ligne.etat]}>
                      {t(`verification.etats.${cleEtat(ligne.etat)}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <p className="font-medium">
                      {`${ligne.prenom} ${ligne.nom}`.trim() || VALEUR_ABSENTE}
                    </p>
                    <p className="text-muted-foreground text-xs">{ligne.emailPro}</p>
                  </TableCell>
                  <TableCell>
                    <p>{ligne.poste || VALEUR_ABSENTE}</p>
                    <p className="text-muted-foreground text-xs">{ligne.departement}</p>
                  </TableCell>
                  <TableCell>{ligne.manager || VALEUR_ABSENTE}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {/^\d{4}-\d{2}-\d{2}$/.test(ligne.dateEmbauche)
                      ? dateFr(ligne.dateEmbauche)
                      : ligne.dateEmbauche || VALEUR_ABSENTE}
                  </TableCell>
                  <TableCell className="min-w-64 text-sm">
                    {(parLigne.get(ligne.ligne) ?? []).map((texte) => (
                      <p key={texte}>{texte}</p>
                    ))}
                    {ligne.matricule && conflits.has(ligne.matricule.toUpperCase()) ? (
                      <p>{t('verification.dejaPresent')}</p>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          {visibles.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('verification.vide')}</p>
          ) : null}
          {visibles.length > limite ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setLimite(limite + LIGNES_PAR_PAGE)}
            >
              {t('verification.plus', { nombre: visibles.length - limite })}
            </Button>
          ) : null}
        </>
      ) : null}

      {rapport.erreurs.length > 0 ? (
        <Button type="button" variant="outline" onClick={onTelecharger}>
          {t('rapport.telecharger')}
        </Button>
      ) : null}
    </div>
  );
}

/** Code de refus → clé de traduction. */
function cleDeRefus(erreur: ErreurLigne): string {
  return erreur.regle
    .replace('import-', '')
    .replace(/-([a-z])/g, (_, lettre: string) => lettre.toUpperCase());
}
