import { EXTRAIT_MAX } from '@hrp/shared';
import { DESCRIPTEUR_LOCAL, FournisseurLexicalLocal } from './fournisseur';

/**
 * Le fournisseur lexical local (`HRP-130`).
 *
 * Il rend des **détections**, jamais des écritures (`CA-1`) : ce qui
 * s'éprouve ici est ce qu'il trouve, avec quelle confiance, et l'extrait
 * qui le justifie — borné à `EXTRAIT_MAX`, puisque seul cet extrait survit
 * à l'analyse.
 */
describe('HRP-130 — fournisseur lexical local', () => {
  const fournisseur = new FournisseurLexicalLocal();
  const extraire = (texte: string, referentiel: string[] = []) =>
    fournisseur.extraire({ texte, referentiel });

  it('CA-5 — déclare un descripteur sans transmission extérieure ni modèle', () => {
    expect(fournisseur.descripteur).toBe(DESCRIPTEUR_LOCAL);
    expect(DESCRIPTEUR_LOCAL).toMatchObject({
      code: 'LOCAL_LEXICAL',
      transmissionExterne: false,
      modele: null,
    });
    expect(DESCRIPTEUR_LOCAL.conservation).toMatch(/30 jours/);
  });

  it('rend une liste vide pour un texte sans compétence', async () => {
    expect(await extraire('Bonjour, ceci est une lettre.')).toEqual([]);
  });

  it('trouve une entrée du lexique par l’une de ses variantes, accents ignorés', async () => {
    const [detection, ...reste] = await extraire(
      'Expérience en négociation avec des fournisseurs.',
    );
    expect(reste).toEqual([]);
    expect(detection).toMatchObject({ libelle: 'Négociation', confiance: 55 });
    expect(detection?.extrait).toContain('négociation');
  });

  it('part plus bas pour un terme ambigu, plus haut pour le référentiel de l’entreprise', async () => {
    const detections = await extraire('Notre équipe : communication interne, Maîtrise d’œuvre.', [
      'Maîtrise d’œuvre',
    ]);
    expect(detections.map((d) => [d.libelle, d.confiance])).toEqual([
      ['Maîtrise d’œuvre', 70],
      ['Communication', 35],
    ]);
  });

  it('le libellé du référentiel l’emporte sur l’entrée du lexique qui dit la même chose', async () => {
    const detections = await extraire('Développement Python et python scientifique.', ['Python']);
    expect(detections).toHaveLength(1);
    // Référentiel (70) + une seconde occurrence (8).
    expect(detections[0]).toMatchObject({ libelle: 'Python', confiance: 78 });
  });

  it('relève la confiance par le nombre d’occurrences et par une section « Compétences »', async () => {
    const texte = [
      'Parcours : projets Docker.',
      'Compétences',
      '- Docker, docker compose, Docker Swarm',
    ].join('\n');
    const [docker] = await extraire(texte);
    // 55 + min(16, 2 × 8) + 10 (section).
    expect(docker).toMatchObject({ libelle: 'Docker', confiance: 81 });
    // L'extrait cite la **première** occurrence.
    expect(docker?.extrait.startsWith('Parcours')).toBe(true);
  });

  it('plafonne la confiance à 95', async () => {
    const texte = `Compétences\n${Array.from({ length: 6 }, () => 'Kubernetes').join(', ')}`;
    const [k8s] = await extraire(texte, ['Kubernetes']);
    expect(k8s?.confiance).toBe(95);
  });

  it('retient l’occurrence la plus tôt quand une variante plus tardive dans la liste précède', async () => {
    // « k8s » est la seconde variante, mais vient en premier dans le texte.
    const [k8s] = await extraire('Clusters k8s en production, puis Kubernetes managé.');
    expect(k8s?.libelle).toBe('Kubernetes');
    expect(k8s?.extrait).toMatch(/^Clusters k8s/);
  });

  it('respecte les bords de mot : « node.js » ne trouve ni « js » ni « node »', async () => {
    const libelles = (await extraire('Back-end en node.js et Excel.')).map((d) => d.libelle);
    expect(libelles).toEqual(['Excel', 'Node.js']);
    // Un point suivi d'un espace ferme le mot.
    expect((await extraire('Maîtrise de SQL.')).map((d) => d.libelle)).toEqual(['SQL']);
    // Un mot qui en contient un autre ne compte pas : « javascripts » n'est pas « java ».
    expect((await extraire('Des javascripteurs.')).map((d) => d.libelle)).toEqual([]);
  });

  it('ignore un libellé du référentiel trop court pour être cherché', async () => {
    expect(await extraire('Langage R pour les statistiques.', ['R'])).toEqual([
      expect.objectContaining({ libelle: 'Statistiques' }),
    ]);
  });

  it('borne l’extrait à EXTRAIT_MAX et marque ce qui a été coupé', async () => {
    const remplissage = 'lorem ipsum dolor sit amet '.repeat(20);
    const [detection] = await extraire(`${remplissage}Figma ${remplissage}`);
    expect(detection?.extrait.startsWith('…')).toBe(true);
    expect(detection?.extrait.endsWith('…')).toBe(true);
    expect(detection?.extrait.length).toBeLessThanOrEqual(EXTRAIT_MAX);
  });

  it('borne aussi l’extrait quand le libellé lui-même est plus long que la place', async () => {
    const libelle = `Conduite ${'tres '.repeat(60)}longue`;
    const [detection] = await extraire(`Avant ${libelle} après`, [libelle]);
    expect(detection?.extrait.length).toBeLessThanOrEqual(EXTRAIT_MAX);
  });

  it('départage à confiance égale par le libellé, et plafonne le nombre de détections', async () => {
    const referentiel = Array.from({ length: 50 }, (_, i) => `Outil${String(i).padStart(2, '0')}`);
    const detections = await extraire(referentiel.join(' '), referentiel);
    expect(detections).toHaveLength(40);
    expect(detections[0]?.libelle).toBe('Outil00');
    expect(detections[39]?.libelle).toBe('Outil39');
  });
});
