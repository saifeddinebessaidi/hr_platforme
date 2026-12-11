import { EXC_C14N, canonicaliser } from './c14n';
import { analyserXml, enfant, type ElementXml } from './xml';

/**
 * Canonicalisation exclusive (`HRP-133`). Les vecteurs sont écrits **à la
 * main**, sortie attendue comprise : confronter le module à lui-même (le
 * signataire des suites SAML l'emploie) ne dirait rien de sa conformité, et
 * une divergence avec la norme ferait échouer les signatures des vrais
 * fournisseurs.
 */

const c14n = (source: string, options?: Parameters<typeof canonicaliser>[1]): string =>
  canonicaliser(analyserXml(source), options);

describe('canonicaliser — rendu', () => {
  it('annonce l’algorithme exclusif sans commentaires', () => {
    expect(EXC_C14N).toBe('http://www.w3.org/2001/10/xml-exc-c14n#');
  });

  it('rend les éléments vides en paire de balises', () => {
    expect(c14n('<a><b/><c></c></a>')).toBe('<a><b></b><c></c></a>');
  });

  it('retire les commentaires et la déclaration XML', () => {
    expect(c14n('<?xml version="1.0"?><!-- tête --><a>x<!-- milieu -->y</a>')).toBe('<a>xy</a>');
  });

  it('rend une section CDATA comme du texte échappé', () => {
    expect(c14n('<a><![CDATA[<b> & ]]></a>')).toBe('<a>&lt;b&gt; &amp; </a>');
  });

  it('échappe le texte : &, <, > et le retour chariot, pas les guillemets', () => {
    expect(c14n(`<a>&amp;&lt;&gt;"'&#13;</a>`)).toBe(`<a>&amp;&lt;&gt;"'&#xD;</a>`);
  });

  it('échappe les attributs : &, <, ", tabulation, saut de ligne, retour chariot — pas >', () => {
    expect(c14n(`<a v='&amp;&lt;"&gt;&#9;&#10;&#13;'/>`)).toBe(
      '<a v="&amp;&lt;&quot;>&#x9;&#xA;&#xD;"></a>',
    );
  });

  it('remplace les guillemets simples d’un attribut par des doubles', () => {
    expect(c14n(`<a v='x'/>`)).toBe('<a v="x"></a>');
  });

  it('trie les attributs par (URI, nom local), les sans-espace d’abord', () => {
    expect(c14n('<a xmlns:p="urn:z" xmlns:q="urn:y" p:b="1" q:a="2" c="3" b="4"/>')).toBe(
      '<a xmlns:p="urn:z" xmlns:q="urn:y" b="4" c="3" q:a="2" p:b="1"></a>',
    );
  });

  it('trie par nom local deux attributs du même espace', () => {
    expect(c14n('<a xmlns:p="urn:p" p:z="1" p:y="2"/>')).toBe(
      '<a xmlns:p="urn:p" p:y="2" p:z="1"></a>',
    );
  });

  it('rend les attributs xml:* sans jamais déclarer l’espace XML', () => {
    expect(c14n('<a xml:lang="fr"><b xml:space="preserve"/></a>')).toBe(
      '<a xml:lang="fr"><b xml:space="preserve"></b></a>',
    );
  });

  it('trie par point de code et non selon la langue', () => {
    // « B » (0x42) précède « a » (0x61) ; localeCompare dirait l'inverse.
    expect(c14n('<e a="1" B="2"/>')).toBe('<e B="2" a="1"></e>');
  });
});

describe('canonicaliser — espaces de noms', () => {
  it('n’émet que les déclarations utilisées visiblement', () => {
    expect(c14n('<a xmlns="urn:u" xmlns:p="urn:p"><b/></a>')).toBe('<a xmlns="urn:u"><b></b></a>');
  });

  it('déclare un préfixe là où il est employé, pas là où il a été écrit', () => {
    expect(c14n('<a xmlns:p="urn:p"><p:b><p:c/></p:b></a>')).toBe(
      '<a><p:b xmlns:p="urn:p"><p:c></p:c></p:b></a>',
    );
  });

  it('déclare un préfixe employé par un attribut seulement', () => {
    expect(c14n('<a xmlns:p="urn:p" p:x="1"/>')).toBe('<a xmlns:p="urn:p" p:x="1"></a>');
  });

  it('redéclare un préfixe dont la valeur change chez l’enfant', () => {
    expect(c14n('<p:a xmlns:p="urn:v"><p:b xmlns:p="urn:w"/></p:a>')).toBe(
      '<p:a xmlns:p="urn:v"><p:b xmlns:p="urn:w"></p:b></p:a>',
    );
  });

  it('trie les déclarations par préfixe', () => {
    expect(c14n('<z:a xmlns:z="urn:z" xmlns:b="urn:b" b:x="1"/>')).toBe(
      '<z:a xmlns:b="urn:b" xmlns:z="urn:z" b:x="1"></z:a>',
    );
  });

  it('rend xmlns="" seulement pour défaire un défaut non vide déjà rendu', () => {
    expect(c14n('<a xmlns="urn:u"><b xmlns=""><c/></b></a>')).toBe(
      '<a xmlns="urn:u"><b xmlns=""><c></c></b></a>',
    );
    // Aucun défaut rendu au-dessus : rien à défaire.
    expect(c14n('<a><b xmlns=""/></a>')).toBe('<a><b></b></a>');
    // Un défaut écrit mais jamais rendu (l'élément est préfixé) : rien non plus.
    expect(c14n('<p:a xmlns:p="urn:p" xmlns="urn:u"><b xmlns=""/></p:a>')).toBe(
      '<p:a xmlns:p="urn:p"><b></b></p:a>',
    );
  });

  it('un sous-arbre emporte les déclarations héritées qu’il utilise', () => {
    const racine = analyserXml('<r xmlns="urn:r" xmlns:p="urn:p" xmlns:q="urn:q"><p:b c="1"/></r>');
    const b = enfant(racine, 'urn:p', 'b') as ElementXml;
    expect(canonicaliser(b)).toBe('<p:b xmlns:p="urn:p" c="1"></p:b>');
  });

  it('un sous-arbre sans préfixe déclare le défaut hérité', () => {
    const racine = analyserXml('<r xmlns="urn:r"><b/></r>');
    expect(canonicaliser(enfant(racine, 'urn:r', 'b') as ElementXml)).toBe('<b xmlns="urn:r"></b>');
  });
});

describe('canonicaliser — liste inclusive', () => {
  it('rend un préfixe de la liste même inutilisé, une seule fois', () => {
    expect(c14n('<a xmlns:p="urn:p"><b/></a>', { prefixesInclusifs: ['p'] })).toBe(
      '<a xmlns:p="urn:p"><b></b></a>',
    );
  });

  it('#default désigne l’espace par défaut', () => {
    const racine = analyserXml('<r xmlns="urn:r" xmlns:p="urn:p"><p:b/></r>');
    const b = enfant(racine, 'urn:p', 'b') as ElementXml;
    expect(canonicaliser(b, { prefixesInclusifs: ['#default'] })).toBe(
      '<p:b xmlns="urn:r" xmlns:p="urn:p"></p:b>',
    );
  });

  it('ignore un préfixe de la liste qui n’est pas en vigueur', () => {
    expect(c14n('<a/>', { prefixesInclusifs: ['absent'] })).toBe('<a></a>');
  });

  it('ne déclare jamais xml, même demandé', () => {
    expect(c14n('<a/>', { prefixesInclusifs: ['xml'] })).toBe('<a></a>');
  });
});

describe('canonicaliser — exclusion (signature enveloppée)', () => {
  it('retire l’élément exclu et lui seul', () => {
    const racine = analyserXml('<a><s><t/></s>x<b/></a>');
    const s = enfant(racine, '', 's');
    expect(canonicaliser(racine, { exclure: s })).toBe('<a>x<b></b></a>');
  });

  it('ignore un élément exclu absent du sous-arbre', () => {
    const autre = analyserXml('<z/>');
    expect(c14n('<a><b/></a>', { exclure: autre })).toBe('<a><b></b></a>');
  });

  it('options nulles : rien n’est exclu', () => {
    expect(c14n('<a><b/></a>', { exclure: null })).toBe('<a><b></b></a>');
  });
});
