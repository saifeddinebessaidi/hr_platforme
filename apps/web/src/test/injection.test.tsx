import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DemandeDetail } from '@hrp/shared';
import { describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { DetailDemande } from '@/components/conges/detail-demande';
import { render, screen } from '@/test/render';

/**
 * Neutralisation du contenu injecté (`HRP-101`, `CA-5`, `NFR-SEC-04`).
 *
 * Le produit stocke du texte libre écrit par des utilisateurs — motifs de
 * refus, commentaires d'évaluation, justifications — et le réaffiche à
 * d'autres, souvent plus haut dans la hiérarchie. C'est la définition d'une
 * injection **stockée** : celle qui s'exécute dans le navigateur d'un
 * responsable RH, pas dans celui de son auteur.
 *
 * React échappe tout ce qu'il rend comme enfant, et c'est la vraie protection.
 * Ce fichier ne la rejoue donc pas : il vérifie les deux façons de la perdre.
 *
 *  1. **Un rendu réel**, sur un composant qui affiche du texte venu du
 *     serveur, avec une charge utile dedans. Si le rendu change de forme un
 *     jour — un `innerHTML` pour « garder les retours à la ligne » —, ce test
 *     tombe.
 *  2. **L'absence des portes de sortie**, cherchée dans tout le code du web.
 *     `dangerouslySetInnerHTML` est la seule façon simple d'annuler
 *     l'échappement de React, et elle s'ajoute en une ligne sans rien casser.
 *
 * Le second contrôle **se vérifie lui-même** (`HRP-074`, `HRP-085`, `HRP-090`)
 * : un scan qui ne trouve jamais rien passe aussi sur un fichier fautif.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

/** Charges utiles classiques : balise, attribut d'événement, URL de script. */
const CHARGES = [
  '<script>window.__xss = 1</script>',
  '"><img src=x onerror="window.__xss = 1">',
  'javascript:window.__xss=1',
] as const;

const DETAIL = (motif: string): DemandeDetail =>
  ({
    id: 'd-1',
    employeId: 'e-1',
    typeCongeId: 't-cp',
    typeCode: 'CP',
    typeNature: 'CONGE' as const,
    titre: null,
    heureDebutMinutes: null,
    dureeMinutes: null,
    typeLibelle: 'Congé payé',
    typeCouleur: '#2e7d32',
    debut: '2027-06-07',
    fin: '2027-06-08',
    debutDemiJournee: 'MATIN',
    finDemiJournee: 'APRES_MIDI',
    demiJournees: 4,
    statut: 'REFUSEE',
    motif,
    justificatifId: null,
    valideurId: 'u-manager',
    valideurSource: 'MANAGER',
    soumiseLe: '2027-05-20T08:00:00.000Z',
    decideLe: '2027-05-21T08:00:00.000Z',
    motifDerogation: null,
    workflowId: null,
    etapeCircuit: null,
    demandeur: {
      employeId: 'e-1',
      nom: 'Leïla Jaziri',
      poste: 'Ingénieure',
      departement: 'Produit',
      site: 'Tunis',
    },
    decompte: { demiJournees: 4, jours: [], parExercice: [] },
    soldeLisible: true,
    soldeDemiJournees: 16,
    soldeApresDemiJournees: 12,
    decompteDuSolde: true,
    absencesEquipe: [],
    historique: [],
    decision: {
      statut: 'REFUSEE',
      le: '2027-05-21T08:00:00.000Z',
      parNom: 'Sami Trabelsi',
      motif,
    },
    peutDecider: false,
    agissantPour: null,
    annulation: {
      autorise: false,
      refus: null,
      motifObligatoire: false,
      prorata: false,
      restitutionDemiJournees: 0,
    },
  }) as DemandeDetail;

describe('CA-5 — le texte libre est rendu comme du texte', () => {
  it.each(CHARGES)('neutralise %s dans un motif réaffiché', async (charge) => {
    apiFetch.mockResolvedValue(DETAIL(charge));

    const { container } = render(<DetailDemande id="d-1" />);
    await screen.findByText(/Leïla Jaziri/);

    // Rien n'a été interprété : pas de balise, pas de gestionnaire d'événement.
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img[onerror]')).toBeNull();
    expect((globalThis as Record<string, unknown>)['__xss']).toBeUndefined();

    // Et le texte est bien là, lisible : neutraliser n'est pas effacer — un
    // motif vidé de sa substance empêcherait de comprendre un refus.
    expect(container.textContent).toContain(charge);
  });
});

describe('CA-5 — aucune porte de sortie de l’échappement', () => {
  const RACINE = join(import.meta.dirname, '..');

  /** Les sinks qui rendent du HTML brut, déclarés nommément. */
  const SINKS = ['dangerouslySetInnerHTML', '.innerHTML', '.outerHTML', 'document.write('] as const;

  function fichiersSources(racine: string): string[] {
    const trouves: string[] = [];
    for (const entree of readdirSync(racine, { withFileTypes: true })) {
      const chemin = join(racine, entree.name);
      if (entree.isDirectory()) trouves.push(...fichiersSources(chemin));
      else if (/\.tsx?$/.test(entree.name) && !/\.(test|spec)\.tsx?$/.test(entree.name))
        trouves.push(chemin);
    }
    return trouves;
  }

  it('inspecte réellement les sources', () => {
    // Garde-fou du garde-fou : un scan qui ne lit rien ne trouve rien.
    expect(fichiersSources(RACINE).length).toBeGreaterThan(50);
  });

  it('ne trouve aucun rendu de HTML brut dans le web', () => {
    const fautifs = fichiersSources(RACINE)
      .flatMap((fichier) => {
        const contenu = readFileSync(fichier, 'utf8');
        return SINKS.filter((sink) => contenu.includes(sink)).map(
          (sink) => `${relative(RACINE, fichier)} → ${sink}`,
        );
      })
      .sort();

    expect(fautifs).toEqual([]);
  });

  it('se vérifie lui-même : un fichier fautif serait attrapé', () => {
    const fautif = 'const x = <div dangerouslySetInnerHTML={{ __html: motif }} />;';
    expect(SINKS.some((sink) => fautif.includes(sink))).toBe(true);

    const sain = 'const x = <div>{motif}</div>;';
    expect(SINKS.some((sink) => sain.includes(sink))).toBe(false);
  });
});
