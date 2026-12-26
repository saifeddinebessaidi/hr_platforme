/**
 * Villes proposées par pays.
 *
 * Une **liste de propositions, pas un référentiel** : les principales villes
 * des pays où nos clients ont des sites. L'écran y ajoute celles que
 * l'entreprise a déjà saisies et laisse en ajouter une — un pays absent d'ici
 * reste donc utilisable, il commence seulement par « Ajouter une ville ».
 */
const VILLES: Readonly<Record<string, string>> = {
  TN: 'Ariana|Béja|Ben Arous|Bizerte|Djerba|Gabès|Gafsa|Hammamet|Jendouba|Kairouan|Kasserine|Kébili|Le Kef|La Marsa|Mahdia|La Manouba|Médenine|Monastir|Nabeul|Sfax|Sidi Bouzid|Siliana|Sousse|Tataouine|Tozeur|Tunis|Zaghouan',
  DZ: 'Adrar|Alger|Annaba|Batna|Béjaïa|Biskra|Blida|Boumerdès|Constantine|Djelfa|Ghardaïa|Mostaganem|Oran|Ouargla|Sétif|Sidi Bel Abbès|Skikda|Tamanrasset|Tiaret|Tizi Ouzou|Tlemcen',
  MA: 'Agadir|Béni Mellal|Casablanca|Dakhla|El Jadida|Essaouira|Fès|Kénitra|Khouribga|Laâyoune|Marrakech|Meknès|Mohammédia|Nador|Oujda|Rabat|Safi|Salé|Tanger|Témara|Tétouan',
  LY: 'Benghazi|Misrata|Sabha|Syrte|Tobrouk|Tripoli|Zaouïa',
  EG: 'Alexandrie|Assouan|Assiout|Gizeh|Hurghada|Ismaïlia|Le Caire|Louxor|Mansourah|Port-Saïd|Suez|Tanta|Zagazig',
  MR: 'Atar|Kaédi|Kiffa|Nouadhibou|Nouakchott|Rosso|Zouérat',
  SN: 'Dakar|Diourbel|Kaolack|Kolda|Louga|Mbour|Rufisque|Saint-Louis|Tambacounda|Thiès|Touba|Ziguinchor',
  CI: 'Abengourou|Abidjan|Bouaké|Daloa|Gagnoa|Grand-Bassam|Korhogo|Man|San-Pédro|Yamoussoukro',
  ML: 'Bamako|Gao|Kayes|Koulikoro|Mopti|Ségou|Sikasso|Tombouctou',
  BF: 'Banfora|Bobo-Dioulasso|Koudougou|Ouagadougou|Ouahigouya',
  NE: 'Agadez|Maradi|Niamey|Tahoua|Zinder',
  TG: 'Atakpamé|Kara|Kpalimé|Lomé|Sokodé',
  BJ: 'Abomey-Calavi|Bohicon|Cotonou|Djougou|Parakou|Porto-Novo',
  GN: 'Conakry|Kankan|Kindia|Labé|Nzérékoré',
  CM: 'Bafoussam|Bamenda|Douala|Garoua|Kribi|Limbé|Maroua|Ngaoundéré|Yaoundé',
  GA: 'Franceville|Lambaréné|Libreville|Oyem|Port-Gentil',
  CG: 'Brazzaville|Dolisie|Nkayi|Ouesso|Pointe-Noire',
  CD: 'Bukavu|Goma|Kananga|Kinshasa|Kisangani|Lubumbashi|Matadi|Mbuji-Mayi',
  TD: 'Abéché|Moundou|N’Djamena|Sarh',
  NG: 'Abeokuta|Abuja|Benin City|Calabar|Enugu|Ibadan|Ilorin|Jos|Kaduna|Kano|Lagos|Onitsha|Port Harcourt|Uyo|Warri',
  GH: 'Accra|Cape Coast|Ho|Koforidua|Kumasi|Sunyani|Takoradi|Tamale|Tema',
  KE: 'Eldoret|Kisumu|Machakos|Malindi|Mombasa|Nairobi|Nakuru|Nyeri|Thika',
  UG: 'Arua|Entebbe|Gulu|Jinja|Kampala|Lira|Mbale|Mbarara',
  TZ: 'Arusha|Dar es Salaam|Dodoma|Mbeya|Morogoro|Mwanza|Zanzibar',
  RW: 'Butare|Gisenyi|Kigali|Musanze',
  ET: 'Addis-Abeba|Adama|Bahir Dar|Dire Dawa|Hawassa|Mekele',
  ZA: 'Bloemfontein|Durban|Gqeberha|Johannesburg|Le Cap|Polokwane|Pretoria|Soweto',
  MG: 'Antananarivo|Antsirabe|Antsiranana|Fianarantsoa|Mahajanga|Toamasina',
  MU: 'Beau Bassin-Rose Hill|Curepipe|Ébène|Port-Louis|Quatre Bornes|Vacoas-Phoenix',
  FR: 'Aix-en-Provence|Amiens|Angers|Besançon|Bordeaux|Boulogne-Billancourt|Brest|Caen|Clermont-Ferrand|Dijon|Grenoble|La Défense|Le Havre|Le Mans|Lille|Limoges|Lyon|Marseille|Metz|Montpellier|Mulhouse|Nancy|Nantes|Nice|Nîmes|Orléans|Paris|Perpignan|Poitiers|Reims|Rennes|Rouen|Saint-Denis|Saint-Étienne|Strasbourg|Toulon|Toulouse|Tours|Villeurbanne',
  BE: 'Anvers|Bruges|Bruxelles|Charleroi|Gand|Liège|Louvain|Mons|Namur',
  CH: 'Bâle|Berne|Fribourg|Genève|Lausanne|Lucerne|Lugano|Neuchâtel|Zurich',
  LU: 'Differdange|Dudelange|Esch-sur-Alzette|Luxembourg',
  DE: 'Berlin|Brême|Cologne|Dortmund|Dresde|Düsseldorf|Essen|Francfort-sur-le-Main|Hambourg|Hanovre|Leipzig|Munich|Nuremberg|Stuttgart',
  ES: 'Alicante|Barcelone|Bilbao|Grenade|Madrid|Malaga|Murcie|Palma|Saragosse|Séville|Valence|Valladolid',
  IT: 'Bari|Bologne|Catane|Florence|Gênes|Milan|Naples|Palerme|Rome|Turin|Venise|Vérone',
  PT: 'Braga|Coimbra|Faro|Funchal|Lisbonne|Porto|Setúbal',
  NL: 'Amsterdam|Eindhoven|Groningue|La Haye|Rotterdam|Utrecht',
  GB: 'Belfast|Birmingham|Bristol|Cardiff|Édimbourg|Glasgow|Leeds|Liverpool|Londres|Manchester|Newcastle|Sheffield',
  IE: 'Cork|Dublin|Galway|Limerick',
  TR: 'Adana|Ankara|Antalya|Bursa|Gaziantep|Istanbul|Izmir|Konya',
  AE: 'Abou Dabi|Ajman|Al Ain|Charjah|Dubaï|Fujaïrah|Ras el Khaïmah',
  SA: 'Dammam|Djeddah|Khobar|La Mecque|Médine|Riyad|Tabuk',
  QA: 'Al Khor|Al Rayyan|Al Wakrah|Doha|Lusail',
  KW: 'Al Ahmadi|Hawalli|Koweït|Salmiya',
  BH: 'Manama|Muharraq|Riffa',
  OM: 'Mascate|Nizwa|Salalah|Sohar',
  JO: 'Amman|Aqaba|Irbid|Zarqa',
  LB: 'Beyrouth|Byblos|Saïda|Tripoli|Tyr|Zahlé',
  CA: 'Calgary|Edmonton|Gatineau|Halifax|Laval|Longueuil|Mississauga|Montréal|Ottawa|Québec|Sherbrooke|Toronto|Trois-Rivières|Vancouver|Winnipeg',
  US: 'Atlanta|Austin|Boston|Chicago|Dallas|Denver|Détroit|Houston|Las Vegas|Los Angeles|Miami|Minneapolis|New York|Philadelphie|Phoenix|Portland|San Diego|San Francisco|San José|Seattle|Washington',
  IN: 'Ahmedabad|Bangalore|Chennai|Hyderabad|Jaipur|Calcutta|Mumbai|New Delhi|Pune',
  CN: 'Canton|Chengdu|Hangzhou|Pékin|Shanghai|Shenzhen|Tianjin|Wuhan',
  HK: 'Hong Kong|Kowloon',
  BR: 'Belo Horizonte|Brasilia|Curitiba|Fortaleza|Porto Alegre|Recife|Rio de Janeiro|Salvador|São Paulo',
};

/** Les villes proposées pour un pays. Vide quand le pays n'est pas couvert. */
export function villesDuPays(pays: string): readonly string[] {
  return VILLES[pays.trim().toUpperCase()]?.split('|') ?? [];
}
