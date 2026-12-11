import {
  XML_TAILLE_MAX,
  XML_URI,
  XmlInvalide,
  analyserXml,
  attribut,
  descendants,
  enfant,
  enfants,
  texteDe,
  tousLesElements,
  type ElementXml,
} from './xml';

/**
 * Lecteur XML strict (`HRP-133`). Ce qu'il **refuse** compte autant que ce
 * qu'il lit : c'est le même arbre qui sert à vérifier la signature et à lire
 * l'identité, et chaque tolérance serait une porte pour un enveloppement.
 */

const refus = (source: string): string => {
  try {
    analyserXml(source);
  } catch (cause) {
    expect(cause).toBeInstanceOf(XmlInvalide);
    return (cause as Error).message;
  }
  throw new Error('le document aurait dû être refusé');
};

describe('analyserXml — ce qui est refusé', () => {
  it.each([
    ['une DTD', '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>', 'DTD'],
    ['une déclaration d’entité seule', '<a><!ENTITY x "y"></a>', 'DTD'],
    ['une entité externe (XXE)', '<!DOCTYPE a SYSTEM "file:///etc/passwd"><a/>', 'DTD'],
    ['une entité inconnue', '<a>&nbsp;</a>', 'entité inconnue'],
    ['une référence non terminée', '<a>&amp</a>', 'référence non terminée'],
    ['une référence numérique nulle', '<a>&#0;</a>', 'référence invalide'],
    ['une référence hors Unicode', '<a>&#x110000;</a>', 'référence invalide'],
    ['une référence illisible', '<a>&#xZZ;</a>', 'référence invalide'],
    ['une instruction de traitement', '<a><?php echo 1 ?></a>', 'instruction de traitement'],
    [
      'une feuille de style en tête',
      '<?xml-stylesheet href="x"?><a/>',
      'instruction de traitement',
    ],
    ['une déclaration XML qui n’est pas en tête', ' <?xml version="1.0"?><a/>', 'instruction'],
    ['une instruction non fermée', '<?xml version="1.0"', 'instruction non fermée'],
    ['un commentaire non fermé', '<a><!-- jamais fermé</a>', 'commentaire non fermé'],
    ['une section CDATA non fermée', '<a><![CDATA[ouverte</a>', 'CDATA non fermée'],
    ['une section CDATA hors de la racine', '<![CDATA[x]]><a/>', 'CDATA hors de la racine'],
    ['du texte avant la racine', 'bonjour<a/>', 'texte hors de la racine'],
    ['du texte après la racine', '<a/>bonjour', 'texte hors de la racine'],
    ['une balise fermante non fermée', '<a></a', 'balise fermante non fermée'],
    ['des balises croisées', '<a><b></a></b>', 'non équilibrées'],
    ['une fermante orpheline', '</a>', 'non équilibrées'],
    ['deux racines', '<a/><b/>', 'plusieurs racines'],
    ['une balise non fermée', '<a><b></b>', 'non fermées'],
    ['un document vide', '   ', 'document vide'],
    ['une balise sans nom', '<a><></a>', 'balise sans nom'],
    ['un nom de balise invalide', '<1a/>', 'nom de balise invalide'],
    ['un nom à deux préfixes', '<a:b:c/>', 'nom de balise invalide'],
    ['un attribut sans valeur', '<a b/>', 'attribut mal formé'],
    ['un attribut sans guillemets', '<a b=c/>', 'attribut mal formé'],
    ['une balise ouvrante tronquée', '<a', 'attribut mal formé'],
    ['un nom d’attribut invalide', '<a 1b="x"/>', 'nom d’attribut invalide'],
    ['une valeur d’attribut non fermée', '<a b="x/>', 'valeur d’attribut non fermée'],
    ['« < » dans une valeur', '<a b="<"/>', '« < »'],
    ['un attribut en double', '<a b="1" b="2"/>', 'attribut en double'],
    [
      'un attribut en double par son nom développé',
      '<a xmlns:p="urn:u" xmlns:q="urn:u" p:x="1" q:x="2"/>',
      'attribut en double',
    ],
    ['un préfixe d’élément non déclaré', '<p:a/>', 'préfixe non déclaré : p'],
    ['un préfixe d’attribut non déclaré', '<a p:x="1"/>', 'préfixe non déclaré : p'],
  ])('refuse %s', (_cas, source, motif) => {
    expect(refus(source)).toContain(motif);
  });

  it('refuse un document au-delà de la taille maximale', () => {
    const enorme = `<a>${'x'.repeat(XML_TAILLE_MAX)}</a>`;
    expect(refus(enorme)).toContain('trop volumineux');
  });

  it('le message nomme le refus pour le journal', () => {
    const erreur = new XmlInvalide('motif');
    expect(erreur.name).toBe('XmlInvalide');
    expect(erreur.message).toBe('XML refusé : motif');
  });
});

describe('analyserXml — ce qui est lu', () => {
  it('admet la déclaration XML en tête, et des blancs autour de la racine', () => {
    const racine = analyserXml('<?xml version="1.0" encoding="UTF-8"?>\n<a/>\n');
    expect(racine.local).toBe('a');
    expect(analyserXml('<?xml?><b/>').local).toBe('b');
  });

  it('résout les espaces de noms, par défaut et préfixés, hérités par les enfants', () => {
    const racine = analyserXml(
      '<r xmlns="urn:defaut" xmlns:p="urn:p"><p:a/><b><c xmlns="urn:autre"/></b></r>',
    );
    expect(racine.uri).toBe('urn:defaut');
    expect(racine.prefix).toBeNull();
    expect(racine.declarations).toEqual(
      new Map([
        ['', 'urn:defaut'],
        ['p', 'urn:p'],
      ]),
    );
    const [a, b] = racine.children as ElementXml[];
    expect(a).toMatchObject({ prefix: 'p', local: 'a', uri: 'urn:p', qname: 'p:a' });
    expect(a?.parent).toBe(racine);
    expect(b?.uri).toBe('urn:defaut');
    expect(b?.declarations.size).toBe(0);
    const c = b?.children[0] as ElementXml;
    expect(c.uri).toBe('urn:autre');
    expect(c.inScope.get('p')).toBe('urn:p');
    expect(c.inScope.get('xml')).toBe(XML_URI);
  });

  it('un élément sans préfixe ni défaut n’a pas d’espace de noms', () => {
    expect(analyserXml('<a/>').uri).toBe('');
  });

  it('un attribut sans préfixe n’appartient pas à l’espace par défaut', () => {
    const racine = analyserXml('<a xmlns="urn:d" xmlns:p="urn:p" b="1" p:c="2" xml:lang="fr"/>');
    expect(racine.attributes).toEqual([
      { qname: 'b', prefix: null, local: 'b', uri: '', value: '1' },
      { qname: 'p:c', prefix: 'p', local: 'c', uri: 'urn:p', value: '2' },
      { qname: 'xml:lang', prefix: 'xml', local: 'lang', uri: XML_URI, value: 'fr' },
    ]);
    // Les déclarations ne sont pas des attributs.
    expect(attribut(racine, 'xmlns')).toBeNull();
  });

  it('décode les entités prédéfinies et les références numériques', () => {
    const racine = analyserXml(`<a v='&lt;&gt;&amp;&quot;&apos;'>&#65;&#x42;&lt;c&gt;&amp;</a>`);
    expect(attribut(racine, 'v')).toBe(`<>&"'`);
    expect(texteDe(racine)).toBe('AB<c>&');
  });

  it('normalise les blancs littéraux d’un attribut, mais pas les références', () => {
    const racine = analyserXml('<a v="x\ty\nz" w="x&#9;y&#10;z"/>');
    expect(attribut(racine, 'v')).toBe('x y z');
    expect(attribut(racine, 'w')).toBe('x\ty\nz');
  });

  it('normalise les fins de ligne du document', () => {
    const racine = analyserXml('<a>x\r\ny\rz</a>');
    expect(texteDe(racine)).toBe('x\ny\nz');
  });

  it('accepte les guillemets simples et les blancs autour de « = »', () => {
    const racine = analyserXml(`<a b = 'un "deux"' c="trois"  ></a  >`);
    expect(attribut(racine, 'b')).toBe('un "deux"');
    expect(attribut(racine, 'c')).toBe('trois');
  });

  it('retire les commentaires et fusionne le texte qui les entoure', () => {
    const racine = analyserXml('<a>avant<!-- caché -->après</a>');
    expect(racine.children).toEqual([{ kind: 'text', value: 'avantaprès' }]);
  });

  it('rend une section CDATA comme du texte brut, sans la décoder', () => {
    const racine = analyserXml('<a>x<![CDATA[<b>&amp;</b>]]>y</a>');
    expect(racine.children).toEqual([{ kind: 'text', value: 'x<b>&amp;</b>y' }]);
  });

  it('garde les commentaires hors de la racine sans les compter', () => {
    expect(analyserXml('<!-- tête --><a/><!-- pied -->').local).toBe('a');
  });

  it('accepte un nom d’élément à points, tirets et chiffres', () => {
    expect(analyserXml('<a.b-c_1/>').local).toBe('a.b-c_1');
  });
});

describe('parcours', () => {
  const racine = analyserXml(
    '<r xmlns="urn:r" xmlns:x="urn:x">' +
      '<x:e id="1">  un  </x:e>texte<x:e id="2"><x:e id="3"/></x:e><f/>' +
      '</r>',
  );

  it('enfants et enfant ne regardent que les enfants directs, par URI et nom local', () => {
    expect(enfants(racine, 'urn:x', 'e').map((e) => attribut(e, 'id'))).toEqual(['1', '2']);
    expect(attribut(enfant(racine, 'urn:x', 'e') as ElementXml, 'id')).toBe('1');
    expect(enfant(racine, 'urn:r', 'e')).toBeNull();
    expect(enfant(racine, 'urn:r', 'f')?.local).toBe('f');
  });

  it('descendants descend toute la profondeur, l’élément compris', () => {
    expect(descendants(racine, 'urn:x', 'e').map((e) => attribut(e, 'id'))).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(descendants(racine, 'urn:r', 'r')).toEqual([racine]);
  });

  it('tousLesElements énumère le document entier dans l’ordre', () => {
    expect(tousLesElements(racine).map((e) => e.local)).toEqual(['r', 'e', 'e', 'e', 'f']);
  });

  it('attribut ne lit que les attributs sans espace de noms', () => {
    const e = analyserXml('<a xmlns:p="urn:p" p:id="x"/>');
    expect(attribut(e, 'id')).toBeNull();
  });

  it('texteDe ne garde que le texte des enfants directs, blancs de bord retirés', () => {
    expect(texteDe(enfant(racine, 'urn:x', 'e') as ElementXml)).toBe('un');
    expect(texteDe(racine)).toBe('texte');
    expect(texteDe(analyserXml('<a/>'))).toBe('');
  });
});
