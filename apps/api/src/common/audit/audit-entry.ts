import { PERMISSIONS, grantedScope, type EffectiveRights, type Permission } from '@hrp/shared';

/**
 * Journal d'audit : vocabulaire, construction d'une entrée, masquage (HRP-026).
 *
 * Tout ce fichier est **pur** : aucune base, aucun contexte implicite. Le
 * service se charge de lire le tenant courant et d'écrire ; ici on décide
 * seulement *ce que* contient une entrée et *ce qui* en est rendu à un
 * lecteur donné. C'est ce qui rend `CA-1` et `CA-3` éprouvables sans base.
 */

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/**
 * Actions consignées. Vocabulaire fermé : un journal dont chaque module
 * inventerait ses verbes ne se filtrerait plus (`HRP-027`, CA-1).
 *
 * Les événements d'authentification gardent leurs noms propres
 * (`auth.login.succeeded`…) : ils sont déjà stables, déjà posés dans le code,
 * et désignent un fait, pas une opération CRUD.
 */
export const AUDIT_ACTIONS = {
  CREER: 'creer',
  MODIFIER: 'modifier',
  SUPPRIMER: 'supprimer',
  /**
   * Mise hors d'usage d'une entité qui ne se supprime pas (`HRP-033`, CA-2).
   *
   * Distinct de `MODIFIER` : « qui a retiré ce département des listes de
   * saisie, et quand ? » est la question que l'on pose six mois plus tard, et
   * elle ne doit pas se chercher parmi toutes les corrections de libellé.
   */
  ARCHIVER: 'archiver',
  /**
   * Fusionner deux compétences en doublon (`HRP-105`, `CA-6`).
   *
   * Un verbe propre et non `MODIFIER` : une fusion réécrit les associations
   * de **tout le monde**, et la chercher parmi les modifications ordinaires
   * du référentiel reviendrait à ne pas l'avoir consignée (`HRP-091`, même
   * arbitrage sur la distinction d'un verbe).
   */
  FUSIONNER: 'fusionner',
  /**
   * Changement de statut d'un dossier employé (`HRP-036`).
   *
   * Distinct de `MODIFIER`, et pour la même raison qu'`ARCHIVER` : « quand
   * cette personne est-elle passée en préavis, et qui l'a saisi ? » est la
   * question que pose un litige prud'homal, et elle ne doit pas se chercher
   * parmi les corrections d'intitulé de poste.
   */
  CHANGER_STATUT: 'changer_statut',
  /**
   * Lancement d'une campagne d'évaluation (`HRP-078`).
   *
   * Distinct de `MODIFIER` : c'est le geste qui **fige l'évaluateur de
   * chacun** (`RG-EVA-01`), et « qui a lancé cette campagne, quand, et
   * combien d'évaluations en sont sorties ? » est la question qu'on pose
   * quand un manager découvre une évaluation qu'il n'attendait pas.
   */
  LANCER: 'lancer',
  /** Clôture d'une campagne : les saisies s'arrêtent, rien n'est supprimé. */
  CLOTURER: 'cloturer',
  /**
   * Changement de manager direct (`HRP-036`).
   *
   * Distinct lui aussi : il déplace la personne dans l'organigramme, change
   * qui l'évalue (`EP-05`) et qui valide ses congés (`EP-03`). Trois effets
   * qu'une ligne « modifié » ne laisserait pas deviner.
   */
  CHANGER_MANAGER: 'changer_manager',
  /** Consultation d'une ressource dont l'accès lui-même doit être tracé. */
  CONSULTER: 'consulter',
  EXPORTER: 'exporter',
  /**
   * Achèvement d'un parcours guidé (`HRP-048`).
   *
   * Distinct de `MODIFIER` : « quand cette entreprise a-t-elle été mise en
   * route, et par qui ? » se pose une fois, et ne doit pas se chercher parmi
   * les cinq déclarations d'étape qui l'ont précédée.
   */
  TERMINER: 'terminer',
  /**
   * Correction manuelle d'un solde de congés (`HRP-058`).
   *
   * Distincte de `MODIFIER` : c'est le seul mouvement qu'une personne décide
   * seule, et « qui a ajouté quatre jours à ce salarié, et pourquoi ? » est
   * la question que pose un contrôle — elle ne doit pas se chercher parmi les
   * acquisitions que la tâche mensuelle écrit toute seule.
   */
  AJUSTER: 'ajuster',
  /**
   * Décision sur une demande de congé (`HRP-062`).
   *
   * Un seul verbe pour valider, refuser et annuler : le sens est dans
   * l'`after`, et trois actions auraient obligé à chercher trois fois pour
   * répondre à « qui a tranché cette demande ? ». Distincte de `MODIFIER`
   * parce que c'est l'acte qui engage l'entreprise — et celui qu'un litige
   * vient relire, avec son motif.
   */
  DECIDER: 'decider',
  /**
   * `HRP-127` — révoquer une délégation par anticipation (`CA-6`). Verbe
   * propre : la chercher parmi les `modifier` reviendrait à ne pas l'avoir
   * consignée (`HRP-080`).
   */
  REVOQUER_DELEGATION: 'revoquer_delegation',
  /**
   * `HRP-129`, `CA-6` — une planification de rapport suspendue parce que son
   * créateur est parti. **Aucun acteur** (`HRP-038`) : personne ne la décide,
   * elle découle d'un départ déjà consigné.
   */
  SUSPENDRE: 'suspendre',
  /**
   * `HRP-130` — une extraction assistée a lu un document. Un verbe propre :
   * « qui a fait analyser mon CV, et quand ? » ne se cherche pas parmi les
   * consultations ordinaires (`HRP-080`, `HRP-091`).
   */
  EXTRAIRE: 'extraire',
  /** `HRP-131`, `CA-8` — une synthèse générée, avec son périmètre et ses indicateurs. */
  SYNTHETISER: 'synthetiser',
  /**
   * `HRP-132` — le jeu des comptes qui reçoivent un rapport composé.
   *
   * Distinct de `MODIFIER` : « depuis quand Untel lit-il ce rapport, et qui
   * le lui a donné ? » ne se cherche pas parmi les retouches de définition.
   */
  PARTAGER: 'partager',
  /**
   * `HRP-132`, `CA-8` — un rapport dont le créateur est parti, repris par un
   * autre compte qui en devient l'auteur.
   */
  REPRENDRE: 'reprendre',
  /**
   * Authentification unique (`HRP-133`). **Trois verbes et non un** : couper
   * le SSO — souvent depuis le compte de secours, un jour de panne — n'est
   * pas le régler, et une connexion par le fournisseur ou une réponse
   * rejetée sont ce qu'un contrôle de sécurité vient chercher, à part des
   * connexions par mot de passe.
   */
  DESACTIVER_SSO: 'desactiver_sso',
  CONNEXION_SSO: 'connexion_sso',
  CONNEXION_SSO_REFUSEE: 'connexion_sso_refusee',
  /** `CA-3` — un compte né d'une première connexion. */
  APPROVISIONNER: 'approvisionner',
  /** `HRP-130`, `CA-3` — une proposition retenue par une personne. */
  VALIDER_PROPOSITION: 'valider_proposition',
  /** `HRP-130` — une proposition écartée ; la rejeter est aussi une décision. */
  REJETER_PROPOSITION: 'rejeter_proposition',
  /**
   * Changement du valideur d'une demande, sans décision (`HRP-063`, `CA-5`).
   *
   * Distincte de `MODIFIER` : « pourquoi cette demande est-elle passée aux
   * RH ? » se pose le jour où quelqu'un s'étonne de la voir dans sa file, et
   * la réponse ne doit pas se chercher parmi les décisions.
   */
  REAFFECTER: 'reaffecter',
  /**
   * `HRP-066`, `CA-4` — une demande en souffrance remonte aux RH.
   *
   * Action distincte de `reaffecter` : l'une dit « son valideur n'a plus
   * d'accès », l'autre « personne n'a tranché en cinq jours ». Les confondre
   * aurait rendu insoluble la question « pourquoi les RH ont-ils repris cette
   * demande ? ».
   */
  ESCALADER: 'escalader',
  /**
   * Modification refusée par une règle métier (`HRP-080`, `RG-EVA-03`).
   *
   * À l'inverse des refus ordinaires, qui restent des incidents
   * d'exploitation (`HRP-061`) : tenter de changer la grille sous des
   * évaluations en cours est exactement ce qu'une contestation vient
   * vérifier des mois plus tard, et « quelqu'un a-t-il essayé ? » doit avoir
   * une réponse. Distincte de `MODIFIER` : une ligne « modifié » devant une
   * écriture qui n'a pas eu lieu ferait croire à un geste (`HRP-039`).
   */
  MODIFICATION_REFUSEE: 'modification_refusee',
  /**
   * Score d'une évaluation calculé et figé (`HRP-083`, `RG-EVA-04`).
   *
   * Distinct de `modifier` : le score n'est pas une valeur qu'on saisit mais
   * le résultat d'un calcul, et ce qu'une contestation vient vérifier des
   * années plus tard est **quand** il a été posé et **sur quelles entrées** —
   * d'où un `after` qui porte le détail complet, et non le seul chiffre.
   */
  SCORE_CALCULE: 'score_calcule',
  /**
   * Soumission d'une évaluation par son évaluateur (`HRP-082`, `CA-4`).
   *
   * Distincte de `MODIFIER` : c'est le geste qui rend l'évaluation visible
   * des RH et qui en arrête la saisie, et « a-t-il rendu avant l'échéance ? »
   * ne doit pas se chercher parmi les enregistrements automatiques qu'une
   * saisie de quarante minutes a semés toutes les trente secondes.
   */
  SOUMETTRE: 'soumettre',
  /**
   * Finalisation d'une évaluation (`HRP-086`, `RG-EVA-06`, `CA-1`).
   *
   * Distincte de `SOUMETTRE` comme de `MODIFIER` : c'est le geste qui fait
   * d'un document de travail un **acte de gestion** — il verrouille
   * l'évaluation, fige le score que liront une recommandation de prime
   * (`HRP-120`) et les rapports, et ouvre la vue de l'évalué (`RG-EVA-08`).
   * « Qui l'a arrêtée, quand, et sur quel chiffre ? » est la première
   * question d'une contestation, et l'`after` porte donc le score figé.
   */
  FINALISER: 'finaliser',
  /**
   * Évaluation marquée non réalisée à la clôture (`HRP-086`, `CA-6`).
   *
   * Distincte de `FINALISER` : rien n'a été évalué, et consigner les deux
   * sous le même verbe ferait compter comme faites des évaluations qui ne
   * l'ont pas été. Distincte de `CLOTURER`, qui est le geste porté sur la
   * **campagne** : ici la trace est sur le dossier de la personne, qui est
   * l'endroit où on la cherchera.
   */
  MARQUER_NON_REALISEE: 'marquer_non_realisee',
  /**
   * Réouverture d'une évaluation arrêtée (`HRP-087`, `RG-EVA-06`, `CA-1`).
   *
   * **Le seul acte du produit qui défait une décision notifiée.** Son `before`
   * porte le statut, le score figé et le détail du calcul — c'est-à-dire
   * l'état complet d'avant la correction —, son `after` le statut d'arrivée,
   * et son `reason` le motif que `CA-2` exige. Les trois ensemble rendent la
   * réouverture relisible seule, sans recoller d'autres lignes : une
   * contestation demande « qu'est-ce qui a changé, pourquoi, et qui l'a
   * décidé ».
   *
   * Distincte de `MODIFIER` : rien du contenu de l'évaluation ne change ici,
   * c'est la **porte** qui s'ouvre. Et distincte de `FINALISER`, dont elle
   * est l'exact inverse : le journal se lit alors comme une suite de cycles
   * (`CA-5`), sans qu'aucune table n'ait à les tenir.
   */
  ROUVRIR: 'rouvrir',
  /**
   * Critère écarté comme sans objet (`HRP-084`, `CA-2`).
   *
   * Distincte de `MODIFIER` : « pourquoi ce critère a-t-il été écarté, et sur
   * quelle justification ? » est la question qu'une contestation pose des
   * mois plus tard. La chercher parmi les enregistrements automatiques —
   * quatre-vingts par heure de rédaction — reviendrait à ne pas l'avoir
   * consignée.
   */
  EXCLURE_CRITERE: 'exclure_critere',
  /**
   * Évaluation annulée par le départ de l'évalué (`HRP-088`, `CA-7`).
   *
   * Distincte de `MARQUER_NON_REALISEE`, dont elle est le faux jumeau : les
   * deux arrêtent une évaluation qui n'aboutira pas, mais l'une dit
   * « personne ne l'a faite » et l'autre « elle n'avait plus d'objet ». Les
   * confondre ferait porter au manager le départ de son collaborateur, et
   * c'est exactement ce qu'on relira dans le journal l'année suivante. Son
   * `reason` porte le motif (`MOTIFS_ANNULATION`), qui ne vit sur aucune
   * colonne (`HRP-087`, même arbitrage).
   */
  ANNULER: 'annuler',
  /**
   * Note complémentaire ajoutée par le successeur (`HRP-088`, `CA-2`).
   *
   * Distincte de `MODIFIER` : rien de l'évaluation ne change — la copie
   * reste celle de son auteur, c'est un avis qui s'ajoute à côté. « Qui a
   * écrit quoi après la soumission, et quand ? » est précisément ce qu'une
   * contestation vient lire, et le chercher parmi les enregistrements
   * automatiques du rédacteur reviendrait à ne pas l'avoir consigné.
   */
  ANNOTER: 'annoter',
  /**
   * `HRP-089`, `CA-3` — les RH renvoient une évaluation soumise à son auteur.
   *
   * **La même écriture que `ROUVRIR`, un autre verbe** : le pas en arrière
   * `SOUMISE → BROUILLON` est celui que `HRP-087` avait déjà posé, et un
   * second chemin d'écriture aurait fini par ne plus verrouiller dans le
   * même ordre. Mais la trace, elle, doit distinguer : rendre sa copie à un
   * manager pour complément n'est pas défaire une finalisation déjà
   * notifiée à l'évalué, et les relire sous un même mot des années plus tard
   * confondrait un échange ordinaire avec une correction d'acte de gestion.
   */
  RENVOYER: 'renvoyer',
  /**
   * `HRP-090`, `CA-5` — l'évalué a pris connaissance de son évaluation.
   *
   * **Un verbe propre, et `before` nul** : rien n'a été remplacé, un fait
   * s'est produit (`HRP-080`, `HRP-083`, même forme). C'est la pièce qu'on
   * produit quand on demande « l'a-t-il vue, et quand ? », et son `after`
   * porte le **cycle de finalisation** reconnu — sans lui, une évaluation
   * rouverte puis refinalisée rendrait la trace ambiguë (`CA-7`).
   *
   * Le mot dit un **accusé de lecture**, jamais un accord : le journal
   * n'est pas plus autorisé que l'écran à laisser croire à un consentement.
   */
  PRISE_DE_CONNAISSANCE: 'prise_de_connaissance',
  /**
   * `HRP-090`, `CA-6` — l'évalué commente, ou conteste.
   *
   * Distincte d'`ANNOTER`, qui est le geste d'un manager successeur
   * (`HRP-088`) : ce ne sont ni les mêmes auteurs, ni les mêmes pièces, et
   * les relire sous un même mot ferait passer la réponse du sujet pour un
   * avis hiérarchique.
   */
  COMMENTER_EVALUATION: 'commenter_evaluation',
  /**
   * `HRP-091`, `CA-1` — l'entretien est consigné pour la première fois.
   *
   * Distincte de `MODIFIER`, qui porte les reprises : « l'entretien a-t-il
   * eu lieu, et quand l'a-t-on écrit ? » est la question du suivi de
   * campagne (`CA-6`), et la chercher parmi les modifications obligerait à
   * remonter toute une chronologie pour trouver la première.
   */
  ENTRETIEN_CONSIGNE: 'entretien_consigne',
  /**
   * `HRP-092`, `CA-4` — un évaluateur est relancé à la main.
   *
   * Un refus ordinaire reste un incident d'exploitation (`HRP-061`) ; une
   * relance, non : « m'a-t-on prévenu avant de me le reprocher ? » est
   * exactement ce qu'on vient vérifier quand une campagne se termine mal,
   * et la relance automatique de `HRP-093` n'y répond pas — elle part
   * toute seule, celle-ci est un geste. Distincte de `ESCALADER`, qui dit
   * « personne n'a tranché » là où celle-ci dit « on vous attend ».
   *
   * `before` est **nul** : rien n'a été remplacé (`HRP-080`, `HRP-083`).
   */
  RELANCER: 'relancer',
  /**
   * `HRP-091`, `CA-3` — une action de développement est convenue, ou
   * avancée.
   *
   * **Un verbe pour les deux**, à l'inverse de l'entretien : le `before`
   * nul distingue la création de l'avancement sans qu'un second mot soit
   * nécessaire, et c'est la **suite** des états d'une action qu'on vient
   * relire, pas l'instant de sa naissance.
   */
  ACTION_CONVENUE: 'action_convenue',
  /**
   * Saisie d'évaluation refusée à l'évalué lui-même (`HRP-085`, `RG-EVA-02`).
   *
   * Un refus ordinaire reste un incident d'exploitation (`HRP-061`) ; celui-ci
   * est un **fait opposable** — « a-t-il essayé de se noter lui-même ? » est
   * exactement la question qu'une contestation pose des mois plus tard
   * (`HRP-080`, même arbitrage). `before` est nul : rien n'a été remplacé,
   * rien n'a eu lieu.
   *
   * Les tiers n'y figurent pas : leur évaluation n'est pas lue, elle n'existe
   * pas pour eux (**404**), et consigner des 404 remplirait le journal des
   * erreurs de frappe de tout le monde.
   */
  SAISIE_REFUSEE: 'saisie_refusee',
  /**
   * Anonymisation d'un dossier parti (`HRP-099`, `CA-3`, `CA-4`).
   *
   * **Le seul geste du produit qui détruit de la donnée sans retour.**
   * Distinct de `MODIFIER` et de `SUPPRIMER` : rien ne disparaît — la ligne,
   * ses clés et ses agrégats restent —, ce sont les données identifiantes qui
   * sont remplacées, et « quand ce dossier a-t-il été anonymisé, à la demande
   * de qui, et qu'a-t-on remplacé ? » est exactement ce qu'un contrôle vient
   * lire. Son `before` est **nul à dessein** : le journal survit à
   * l'anonymisation, et y recopier le nom qu'on vient d'effacer ferait du
   * registre le dernier endroit où lire la personne.
   */
  ANONYMISER: 'anonymiser',
  /**
   * Passage de la tâche de rétention (`HRP-099`, `CA-1`).
   *
   * **Le rapport de `CA-1` est cette entrée**, et il n'existe pas de table de
   * rapports à côté (`HRP-038`, `HRP-087`, même arbitrage) : un registre
   * enregistré aurait été un second endroit à tenir, à côté de celui qu'un
   * contrôle vient lire. L'acteur est **nul** — personne ne décide d'un
   * passage, il a lieu —, et l'`after` porte le compte par catégorie.
   */
  RETENTION_APPLIQUEE: 'retention_appliquee',
  /**
   * Export des données personnelles d'une personne (`HRP-099`, `CA-2`).
   *
   * Distinct d'`EXPORTER`, qui sort des centaines de lignes **minimales** de
   * l'annuaire ou d'un rapport (`HRP-042`, `HRP-097`) : celui-ci sort tout
   * d'**une** personne, coordonnées comprises, et répond à une demande qui a
   * sa ligne au registre. Les relire sous un même mot aurait mêlé une
   * extraction statistique à une réponse adressée à quelqu'un.
   */
  EXPORT_PERSONNEL: 'export_personnel',
  /**
   * Une demande d'une personne est enregistrée ou reprise (`HRP-099`, `CA-6`).
   *
   * **Un seul verbe pour les deux**, comme l'entretien de `HRP-091` : le
   * `before` nul distingue la réception du traitement sans qu'un second mot
   * soit nécessaire, et c'est la **suite** des états d'une demande qu'on
   * vient relire.
   */
  DEMANDE_ACCES: 'demande_acces',
  /**
   * `HRP-106`, `CA-2` — une étape du circuit a été franchie.
   *
   * Distincte de `DECIDER`, qui est la décision **finale** d'une demande de
   * congé : ici la demande n'est pas tranchée, elle avance. Les relire sous
   * un même mot aurait fait de « approuvé » une réponse ambiguë sur un
   * circuit à deux étapes — celle qu'on vient précisément vérifier quand un
   * poste s'ouvre sans que le directeur se rappelle l'avoir validé.
   */
  /**
   * Une nouvelle version d'un modèle de fiche de poste (`HRP-109`, `CA-2`).
   *
   * **Distincte de `CREER`**, qui ouvre une lignée, et de `MODIFIER`, qui
   * corrige un brouillon : la question qu'on vient poser au journal est
   * « depuis quand attend-on cela de ce métier ? », et un `creer` répété sept
   * fois ne distinguerait pas la septième version d'un septième métier.
   * `before` porte la version dont on part, `after` celle qu'on obtient.
   */
  VERSIONNER: 'versionner',
  /**
   * Une duplication, qui ouvre une **lignée neuve** (`HRP-109`, `CA-3`).
   *
   * Séparée de `VERSIONNER` pour la raison de `HRP-075` : confondre les deux
   * ferait de « Chef de projet » la version 7 de « Développeur back-end », et
   * c'est précisément dans le journal qu'on viendrait chercher laquelle des
   * deux a eu lieu.
   */
  DUPLIQUER: 'dupliquer',
  ETAPE_FRANCHIE: 'etape_franchie',
  /**
   * `HRP-106`, `CA-1` — un poste est ouvert, en interne ou en externe.
   *
   * `RG-POS-01` est la règle que ce verbe rend vérifiable : « ce poste a-t-il
   * été ouvert avant d'être validé ? » se répond en lisant la suite des
   * entrées d'une demande, et un `modifier` générique aurait noyé le geste
   * parmi les enregistrements de saisie (`HRP-080`, `HRP-082`).
   */
  OUVRIR: 'ouvrir',
  /**
   * Inviter un employé à postuler (`HRP-111`, `CA-4`).
   *
   * Un verbe propre et non `CREER` : **rien n'est créé** — la candidature
   * reste un acte de l'employé, et une entrée « créé » devant une invitation
   * laisserait croire qu'elle l'a inscrit (`HRP-039`, `HRP-080`, même soin).
   */
  INVITER: 'inviter',
  /**
   * Information différée du manager d'un candidat interne (`HRP-112`, `CA-5`).
   *
   * Distincte de `CREER`, qui est la candidature elle-même : « son manager
   * a-t-il été averti, et quand ? » est exactement la question que pose un
   * salarié qui s'estime pénalisé d'avoir postulé, et elle ne doit pas se
   * chercher parmi les dépôts. L'entrée n'a **aucun acteur** : personne ne
   * décide le jour dit, l'échéance était fixée à la soumission (`HRP-038`,
   * `HRP-063`, `HRP-093`).
   */
  INFORMER_MANAGER: 'informer_manager',
  /**
   * Activation d'un critère qui **ferme** une porte (`HRP-113`, `CA-4`).
   *
   * Distincte de `MODIFIER` : lier la mobilité interne à la note
   * d'évaluation est une décision d'entreprise aux conséquences lourdes, et
   * « qui l'a prise, quand, et à quel seuil ? » ne doit pas se chercher
   * parmi les réglages de fenêtre (`HRP-080`, `HRP-091`, même arbitrage sur
   * la distinction d'un verbe).
   */
  ACTIVER: 'activer',
  /**
   * Publication externe pendant la fenêtre interne (`HRP-113`, `CA-6`).
   *
   * Distincte d'`OUVRIR` : c'est une **exception** à la politique de
   * l'entreprise, et la chercher parmi les ouvertures ordinaires reviendrait
   * à ne pas l'avoir consignée. Son `reason` porte la justification.
   */
  PUBLICATION_ANTICIPEE: 'publication_anticipee',

  /**
   * `HRP-119`, `CA-4` — une exception budgétaire **accordée**.
   *
   * Un verbe propre, et non `activer` ni `modifier` : la chercher parmi les
   * révisions de budget reviendrait à ne pas l'avoir consignée (`HRP-080`,
   * `HRP-091`, `HRP-113`, même arbitrage sur `publication_anticipee`).
   */
  /**
   * Le manager arrête sa recommandation de prime (`HRP-120`).
   *
   * Distinct de `MODIFIER`, et pour la raison d'`ARCHIVER` : « il a
   * recommandé 2 400 € le 3 mars » est ce qu'une contestation vient lire, et
   * le chercher parmi les corrections de montant que la saisie remplit déjà
   * reviendrait à ne pas l'avoir consigné.
   */
  RECOMMANDER: 'recommander',

  DEROGER: 'deroger',

  /**
   * `HRP-114` — une offre enregistrée sur une plateforme externe.
   *
   * **Un verbe propre et non `creer`** : « où et quand ce poste a-t-il été
   * publié ? » est la question d'un suivi de recrutement, et la chercher
   * parmi les créations de l'entreprise reviendrait à ne pas l'avoir
   * consignée (`HRP-080`, `HRP-091`, `HRP-111`, même arbitrage).
   */
  PUBLIER: 'publier',

  /**
   * `HRP-115`, `CA-3` — un dossier rattaché au poste qui l'a recruté.
   *
   * **Un verbe propre et non `modifier`** : « qui a été recruté sur ce
   * poste ? » est la question d'un suivi de recrutement, et la chercher
   * parmi les modifications de demande reviendrait à ne pas l'avoir
   * consignée (`HRP-080`, `HRP-091`, `HRP-114`, même arbitrage).
   */
  RECRUTER: 'recruter',

  /** `HRP-114`, `CA-4` — la clôture d'une offre, toujours manuelle. */
  CLOTURER_PUBLICATION: 'cloturer_publication',

  /** `HRP-114` — prolonger une offre : la seule date qui bouge. */
  PROLONGER_PUBLICATION: 'prolonger_publication',
  /** Accès refusé : tenant étranger ou hors portée (CA-5). */
  ACCES_REFUSE: 'acces_refuse',
  /**
   * `HRP-123`, `CA-6` — une prime qu'un compte a tenté de traiter alors qu'il
   * en est le bénéficiaire ou qu'il en a déjà traité une autre étape.
   *
   * Distinct de `MODIFICATION_REFUSEE` : « a-t-il tenté de cumuler deux
   * étapes ? » est la question précise qu'un auditeur vient poser, et la
   * chercher parmi les refus de saisie reviendrait à ne pas l'avoir consignée
   * (`HRP-080`, `HRP-085`).
   */
  SEPARATION_REFUSEE: 'separation_refusee',
  /**
   * `HRP-125`, `CA-3` — la déclaration qu'une prime a été versée hors
   * plateforme. Un verbe propre et non `modifier` (`HRP-080`, `HRP-114`) :
   * « qui a déclaré ce versement, et à quelle date ? » est ce qu'un contrôle
   * de paie vient relire.
   */
  CONFIRMER_VERSEMENT: 'confirmer_versement',
  /** `HRP-125`, `CA-8` — l'annulation motivée d'une confirmation erronée. */
  ANNULER_VERSEMENT: 'annuler_versement',
  /**
   * `HRP-126` — la cible d'un objectif réécrite **avant** sa clôture. Un
   * verbe propre et non `modifier` : « le critère a-t-il bougé en cours
   * d'année, et qui l'a changé ? » est ce qu'on vient relire au moment
   * d'évaluer (`HRP-080`, `HRP-091`).
   */
  CRITERE_MODIFIE: 'critere_modifie',
  /**
   * `HRP-134` — un jeton de service fermé avant son terme. Un verbe propre :
   * « qui a coupé l'accès du logiciel de paie, et quand ? » est ce qu'on
   * vient relire le mois où la paie n'a rien reçu.
   */
  REVOQUER: 'revoquer',
  /**
   * `HRP-134`, `CA-6` — chaque appel de l'API de service, avec le jeton, la
   * route et le **volume** rendu. Une lecture qu'on trace, comme un export
   * (`HRP-042`) : ce qui sort de la plateforme sans personne derrière.
   */
  APPEL_SERVICE: 'appel_service',
  /** `HRP-134`, `CA-3`, `CA-4` — un jeton refusé, hors périmètre ou hors d'usage. */
  APPEL_SERVICE_REFUSE: 'appel_service_refuse',
  /** `HRP-134`, `CA-9` — un jeton qui dépasse son quota. */
  APPEL_SERVICE_LIMITE: 'appel_service_limite',
  /**
   * `HRP-135`, `CA-1` — la validation N+2 d'une copie soumise. Un verbe
   * propre et non `valider`, qui dit déjà la décision sur une absence : « qui
   * a relu cette évaluation avant qu'elle soit arrêtée ? » se cherche seul.
   */
  VALIDER_EVALUATION: 'valider_evaluation',
  /** `HRP-135`, `CA-4` — un score ajusté en séance, avant / après et justification. */
  AJUSTER_SCORE: 'ajuster_score',
  /** `HRP-135` — une copie ajoutée à une session de calibration. */
  INCLURE_CALIBRATION: 'inclure_calibration',
  /** `HRP-135` — les paramètres d'évaluation de l'entreprise (`CA-8`). */
  CONFIGURER_EVALUATION: 'configurer_evaluation',
  /**
   * `HRP-136` — changement du mode d'hébergement d'une entreprise : début de
   * bascule, bascule faite, bascule abandonnée. Écrit par
   * `scripts/basculer-entreprise.mjs`, qui recopie la chaîne — un script
   * `.mjs` n'importe pas ce fichier.
   */
  CHANGER_HEBERGEMENT: 'changer_hebergement',
  /**
   * Changements structurants à quatre yeux : la demande, et ses trois issues
   * — chacune son verbe, pour qu'une mutation approuvée se retrouve sans la
   * chercher parmi les `modifier` de la fiche (`HRP-080`, `HRP-091`).
   */
  DEMANDER_CHANGEMENT: 'demander_changement',
  APPROUVER_CHANGEMENT: 'approuver_changement',
  REJETER_CHANGEMENT: 'rejeter_changement',
  ANNULER_CHANGEMENT: 'annuler_changement',
} as const;

export type ActionStandard = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

/** `string & {}` conserve l'autocomplétion tout en acceptant les noms d'événements. */
export type AuditAction = ActionStandard | (string & {});

/** Types de ressources déjà consignés. La liste s'allonge avec les épiques. */
export const AUDIT_RESOURCES = {
  COMPTE: 'compte',
  SESSION: 'session',
  ROLE: 'role',
  ATTRIBUTION: 'attribution',
  ENTREPRISE: 'entreprise',
  /** Structure organisationnelle de l'entreprise (`HRP-033`). */
  SITE: 'site',
  DEPARTEMENT: 'departement',
  EQUIPE: 'equipe',
  ROLE_RH: 'role_rh',
  GRADE: 'grade',
  /** Le référentiel de compétences (`HRP-105`). */
  COMPETENCE: 'competence',
  /**
   * Une compétence détenue par un dossier (`HRP-105`, `CA-2`).
   *
   * Distincte du référentiel : « qui a changé mon niveau » et « qui a renommé
   * la compétence » sont deux questions, et l'entrée porte un `employeeId`
   * pour se retrouver sur le dossier concerné.
   */
  EXTRACTION_COMPETENCES: 'extraction_competences',
  SYNTHESE_RAPPORT: 'synthese_rapport',
  COMPETENCE_EMPLOYE: 'competence_employe',
  /** `HRP-106` — une demande d'ouverture de poste. */
  DEMANDE_POSTE: 'demande_poste',
  /**
   * Un modèle de fiche de poste (`HRP-109`).
   *
   * Une ressource **à part** de la demande, et non une sous-ressource : le
   * catalogue se tient indépendamment des recrutements qu'il sert, et
   * « qui a changé ce que l'entreprise attend d'un développeur ? » n'est pas
   * une question sur une demande.
   */
  MODELE_POSTE: 'modele_fiche_poste',

  /**
   * Les pondérations de la correspondance interne (`HRP-110`).
   *
   * **Consignées, à l'inverse de ce que la spécification annonçait** :
   * changer ces quatre nombres reclasse tous les candidats de tous les
   * postes, et « pourquoi ai-je glissé de la troisième à la onzième
   * place ? » est exactement ce qu'une contestation vient vérifier. La
   * ressource est l'entreprise elle-même — il n'y a qu'un jeu en vigueur.
   */
  PONDERATION_CORRESPONDANCE: 'ponderation_correspondance',

  /**
   * La correspondance interne d'un poste (`HRP-111`, `CA-6`).
   *
   * La ressource est **le poste** et non l'employé : « qui a regardé la
   * correspondance de ce poste » est la question, et une entrée par dossier
   * classé aurait recopié dans le journal la liste même qu'il protège.
   */
  CORRESPONDANCE_POSTE: 'correspondance_poste',
  CANDIDATURE_INTERNE: 'candidature_interne',
  POLITIQUE_MOBILITE: 'politique_mobilite',
  PUBLICATION_EXTERNE: 'publication_externe',
  /**
   * Politique de primes (`HRP-117`, `EXI-PRI-01`).
   *
   * Le journal porte le **barème en entier** : « quel multiplicateur
   * s'appliquait à 82 % en mars ? » est ce qu'une contestation vient relire,
   * et le reconstituer depuis la version suivante donnerait la mauvaise
   * réponse.
   */
  POLITIQUE_PRIME: 'politique_prime',
  /** `HRP-120` — la recommandation de prime d'un dossier pour une campagne. */
  RECOMMANDATION_PRIME: 'recommandation_prime',
  /**
   * `HRP-121` — la planification d'une équipe pour une campagne. Son
   * identifiant est celui de la **campagne** : la planification n'a pas de
   * ligne à elle, elle est la somme des recommandations de l'équipe.
   */
  PLANIFICATION_PRIME: 'planification_prime',
  /** `HRP-119` — l'enveloppe d'un département pour un exercice. */
  BUDGET_PRIME: 'budget_prime',
  OBJECTIF: 'objectif',
  /** `HRP-119` — une dérogation à cette enveloppe, justifiée et tranchée. */
  EXCEPTION_BUDGET: 'exception_budget',
  /** Champ personnalisé déclaré par l'entreprise (`HRP-035`). */
  CHAMP_PERSONNALISE: 'champ_personnalise',
  /** Liste blanche des champs qu'un employé peut modifier (`HRP-035`). */
  CHAMPS_MODIFIABLES: 'champs_modifiables_employe',
  /**
   * Dossier employé (`HRP-035`, `HRP-036`).
   *
   * **Un seul nom**, pour la tentative refusée de `TST-002` comme pour la
   * création du dossier : deux noms pour une même ressource rendraient le
   * journal infiltrable — « montre-moi tout ce qui touche à ce dossier »
   * n'aurait plus de réponse unique, ce qui est précisément ce qu'un
   * vocabulaire fermé est là pour éviter (`HRP-027`, CA-1).
   */
  EMPLOYE: 'employe',
  /** Une demande de changement structurant à quatre yeux. */
  CHANGEMENT_DOSSIER: 'changement_dossier',
  /** Salaire, dans sa table à part (`HRP-036`). */
  SALAIRE: 'salaire',
  /** Modèle de checklist d'intégration ou de départ (`HRP-055`). */
  MODELE_CHECKLIST: 'modele_checklist',
  /** Checklist instanciée sur un dossier (`HRP-055`). */
  CHECKLIST: 'checklist',
  /**
   * Une tâche de checklist (`HRP-055`).
   *
   * Distincte de la checklist : « qui a coché la remise du contrat, et
   * quand ? » est la question que l'on pose, et elle ne doit pas se chercher
   * parmi les instanciations.
   */
  TACHE_CHECKLIST: 'tache_checklist',
  /** Type de congé paramétré par l'entreprise (`HRP-056`). */
  TYPE_CONGE: 'type_conge',
  /**
   * Une **version** de règle d'acquisition (`HRP-056`).
   *
   * L'entrée est toujours une création, jamais une modification : une règle ne
   * se réécrit pas, elle se versionne. « Depuis quand acquiert-on 22 jours, et
   * qui l'a décidé ? » se lit donc comme une suite de créations datées.
   */
  REGLE_ACQUISITION: 'regle_acquisition',
  /** Calendrier de jours fériés et ses jours (`HRP-056`). */
  CALENDRIER_FERIES: 'calendrier_feries',
  /** Solde de congés d'un employé (`HRP-058`). */
  SOLDE_CONGE: 'solde_conge',
  /** Demande de congé (`HRP-060`). */
  DEMANDE_CONGE: 'demande_conge',
  /** Délégation de validation (`HRP-127`). */
  DELEGATION: 'delegation',
  /** Circuit de validation, en version (`HRP-067`). */
  WORKFLOW: 'workflow',
  /**
   * Modèle d'évaluation, en version (`HRP-075`).
   *
   * Les critères n'ont **pas** de ressource à eux : ils n'existent que par
   * leur modèle, et « qui a changé la pondération de l'autonomie ? » se lit
   * dans l'avant/après du modèle. Leur donner un nom propre aurait éparpillé
   * la lecture d'une grille sur deux ressources.
   */
  MODELE_EVALUATION: 'modele_evaluation',
  /**
   * Campagne d'évaluation (`HRP-078`).
   *
   * Les **évaluations** n'ont pas de ressource à elles ici : leur création
   * est un effet du lancement, et l'entrée de lancement en porte le nombre.
   * Celles que `HRP-082` fera avancer en auront une — « qui a soumis cette
   * évaluation, et quand ? » n'est pas la même question.
   */
  CAMPAGNE_EVALUATION: 'campagne_evaluation',
  /**
   * Une évaluation (`HRP-083`, puis `HRP-082` et `HRP-086`).
   *
   * `HRP-078` avait annoncé qu'elle en aurait une « quand `HRP-082` la fera
   * avancer » : le calcul du score arrive avant, et pose la même question —
   * « qui a figé ce chiffre, et quand ? » ne se lit pas dans la campagne.
   */
  EVALUATION: 'evaluation',
  /**
   * Fichier déposé (`HRP-044`).
   *
   * Le dépôt, l'émission d'un lien et la suppression s'y consignent. Le
   * **contenu** n'y figure jamais : le journal dit qu'un document a été
   * téléchargé, pas ce qu'il contient.
   */
  FICHIER: 'fichier',
  /**
   * Document d'un dossier employé (`HRP-045`).
   *
   * Distinct de `fichier` : le socle trace le **contenu** qui entre et sort du
   * stockage, celui-ci trace le **document** et ses règles d'accès. Les
   * confondre rendrait « qui a ouvert ce contrat ? » impossible à distinguer
   * de « qui a téléversé quelque chose ce jour-là ? ».
   */
  DOCUMENT_EMPLOYE: 'document_employe',
  /**
   * Import en masse d'employés (`HRP-047`).
   *
   * L'entrée porte le nom du fichier et son **empreinte** : « est-ce le même
   * fichier qu'hier ? » doit trouver une réponse sans qu'on ait conservé le
   * fichier lui-même.
   */
  IMPORT_EMPLOYES: 'import_employes',
  /** Assistant de mise en route d'une entreprise (`HRP-048`). */
  ASSISTANT: 'assistant_mise_en_route',
  /**
   * L'annuaire pris comme un tout, pour son **export** (`HRP-042`).
   *
   * Distinct de `employe` à dessein : l'export ne touche aucun dossier en
   * particulier, il en sort des centaines d'un coup. Le ranger sous `employe`
   * aurait posé la question « quel dossier ? » à une entrée qui n'y répond
   * pas, et noyé les gestes individuels dans les exports.
   */
  ANNUAIRE: 'annuaire',
  /** `HRP-128` — l'export de l'arbre, distinct de celui de l'annuaire (`HRP-042`). */
  ORGANIGRAMME: 'organigramme',
  /**
   * Un rapport, désigné par le code de son indicateur (`HRP-097`).
   *
   * La ressource est l'**indicateur** et non le fichier : un export n'a pas
   * d'existence à conserver, et ce qu'une contestation vient relire est
   * « qui a sorti la composition du turnover, sur quelle période, et combien
   * de lignes » (`CA-3`).
   */
  RAPPORT: 'rapport',
  /** `HRP-129` — un envoi récurrent de rapport, désigné par son identifiant. */
  PLANIFICATION_RAPPORT: 'planification_rapport',
  /**
   * `HRP-132` — un rapport composé, désigné par son identifiant.
   *
   * Distinct de `rapport`, qui désigne un **indicateur** : un rapport composé
   * en croise plusieurs, et son export se rattache à lui.
   */
  RAPPORT_COMPOSE: 'rapport_compose',
  /** Configuration de l'authentification unique (`HRP-133`). */
  CONFIGURATION_SSO: 'configuration_sso',
  /**
   * Durée de conservation réglée par l'entreprise (`HRP-099`, `CA-1`).
   *
   * La ressource est la **catégorie** et non la ligne : « depuis quand
   * purge-t-on les congés à trois ans ? » se lit comme une suite de réglages
   * datés, et l'identifiant d'une ligne qu'on peut supprimer puis recréer
   * n'aurait rien relié.
   */
  RETENTION: 'retention',
  /** Une demande d'accès, de rectification ou de suppression (`HRP-099`). */
  DEMANDE_ACCES: 'demande_acces',
  /**
   * Un endpoint de l'API, désigné par sa route déclarée. Sert au refus d'accès
   * RH opposé à un opérateur plateforme (`HRP-022`) : la ressource visée n'a
   * pas été atteinte, c'est donc la porte qui est consignée, pas ce qu'il y a
   * derrière.
   */
  ENDPOINT: 'endpoint',
  /** `HRP-134` — un jeton de service, ses appels et ses refus. */
  JETON_SERVICE: 'jeton_service',
  /** `HRP-134` — l'export des éléments de paie depuis l'écran. */
  ELEMENTS_PAIE: 'elements_paie',
  /** `HRP-135` — une session de calibration. */
  SESSION_CALIBRATION: 'session_calibration',
  /** `HRP-135` — les paramètres d'évaluation d'une entreprise. */
  PARAMETRES_EVALUATION: 'parametres_evaluation',
} as const;

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/**
 * Valeur sérialisable en JSON.
 *
 * Le type est contraignant à dessein : ce qui entre dans `before` / `after`
 * est relu des mois plus tard par une requête SQL, pas par le code qui l'a
 * écrit. Une `Date`, une `Decimal` ou une instance de classe y arriveraient
 * sous une forme que personne n'a choisie — à l'appelant de les mettre en
 * forme, pendant qu'il sait encore ce qu'elles valent.
 */
export type ValeurJson =
  string | number | boolean | null | ValeurJson[] | { [k: string]: ValeurJson };

/** Valeurs d'un enregistrement, champ par champ. */
export type Valeurs = { readonly [champ: string]: ValeurJson };

/** Ce qu'un appelant fournit. Tout le reste est déduit du contexte. */
export interface EntreeAudit {
  /** Type de ressource visée : `employe`, `evaluation`, `role`… */
  resourceType: string;
  /** Identifiant de la ressource. Absent pour un acte sans cible précise. */
  resourceId?: string | null | undefined;
  action: AuditAction;

  /**
   * Entreprise concernée. Omise, c'est celle du contexte d'isolation ; `null`
   * désigne explicitement un événement de plateforme (`HRP-022`).
   */
  tenantId?: string | null | undefined;
  /** Acteur. Omis, c'est celui du contexte. */
  actorUserId?: string | null | undefined;
  actorRoles?: readonly string[] | undefined;

  before?: Valeurs | null | undefined;
  after?: Valeurs | null | undefined;

  /**
   * Champs de `before` / `after` à ne montrer qu'aux rôles autorisés (CA-3).
   * Les clés inconnues de `PERMISSION_PAR_CHAMP_SENSIBLE` sont masquées pour
   * tout le monde : le défaut sûr est le refus.
   */
  sensitiveFields?: readonly string[] | undefined;

  /** Motif, obligatoire pour certains actes. Jamais de donnée RH en clair. */
  reason?: string | null | undefined;
  ipAddress?: string | null | undefined;
}

/** Ce que le contexte apporte lorsque l'appelant ne l'a pas précisé. */
export interface ContexteAudit {
  tenantId?: string | null | undefined;
  actorUserId?: string | null | undefined;
  actorRoles?: readonly string[] | undefined;
  traceId?: string | null | undefined;
}

/** Ligne prête à insérer. Les clés absentes deviennent `NULL` en base. */
export interface LigneAudit {
  tenantId: string | null;
  actorUserId: string | null;
  actorRoles: string[];
  resourceType: string;
  resourceId: string | null;
  action: string;
  before?: Valeurs;
  after?: Valeurs;
  sensitiveFields: string[];
  reason: string | null;
  traceId: string | null;
  ipAddress: string | null;
}

/** Valeur hors requête : `getTraceId()` rend un marqueur, pas un identifiant. */
const TRACE_HORS_REQUETE = 'hors-requete';

/**
 * Construit la ligne à insérer.
 *
 * L'appelant l'emporte sur le contexte lorsqu'il a précisé une valeur — un
 * acte consigné « pour le compte de » doit pouvoir nommer son sujet — mais il
 * ne peut pas *inventer* le tenant : l'extension d'isolation réécrit de toute
 * façon le `tenant_id` sur le tenant en portée (`HRP-011`).
 */
export function construireLigne(entree: EntreeAudit, contexte: ContexteAudit = {}): LigneAudit {
  const tenantId = entree.tenantId !== undefined ? entree.tenantId : (contexte.tenantId ?? null);
  const actorUserId =
    entree.actorUserId !== undefined ? entree.actorUserId : (contexte.actorUserId ?? null);
  const traceId = contexte.traceId ?? null;

  return {
    tenantId: tenantId ?? null,
    actorUserId: actorUserId ?? null,
    actorRoles: [...(entree.actorRoles ?? contexte.actorRoles ?? [])],
    resourceType: entree.resourceType,
    resourceId: entree.resourceId ?? null,
    action: entree.action,
    // Clé omise plutôt que `null` : un champ JSON Prisma à `null` exige
    // `JsonNull`, et confondre « pas de valeur avant » avec « la valeur avant
    // était nulle » rendrait le journal ambigu.
    ...(entree.before != null ? { before: entree.before } : {}),
    ...(entree.after != null ? { after: entree.after } : {}),
    sensitiveFields: [...(entree.sensitiveFields ?? [])],
    reason: entree.reason ?? null,
    traceId: traceId === TRACE_HORS_REQUETE ? null : traceId,
    ipAddress: entree.ipAddress ?? null,
  };
}

// ---------------------------------------------------------------------------
// Masquage des champs sensibles — CA-3
// ---------------------------------------------------------------------------

/**
 * Marqueur substitué à une valeur sensible.
 *
 * La **clé reste visible** : « le salaire a changé ce jour-là, par cette
 * personne » est une information d'audit légitime pour qui n'a pas le droit
 * de voir le montant. C'est aussi ce qu'affiche l'écran de `HRP-027` (CA-4).
 */
export const VALEUR_MASQUEE = '•••';

/**
 * Permission exigée pour relire chaque champ sensible.
 *
 * Un champ absent de cette table est masqué pour tout le monde : marquer un
 * champ sensible sans dire qui peut le lire ne doit pas revenir à l'ouvrir.
 */
export const PERMISSION_PAR_CHAMP_SENSIBLE: Readonly<Record<string, Permission>> = {
  salaire: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
  salaireBrut: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
  remuneration: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
  prime: PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER,
  // Fourchette salariale d'un grade (`HRP-033`) : ce n'est le salaire de
  // personne, mais le dire d'un grade revient à le dire de qui le porte.
  salaireMin: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
  salaireMax: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
  montantPrime: PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER,
};

/** Le lecteur peut-il voir la valeur de ce champ sensible ? */
export function peutLireChampSensible(champ: string, droits: EffectiveRights | undefined): boolean {
  if (!droits) return false;
  const permission = PERMISSION_PAR_CHAMP_SENSIBLE[champ];
  if (!permission) return false;
  return grantedScope(droits, permission) !== undefined;
}

function masquerValeurs(
  valeurs: Valeurs | undefined,
  champsMasques: readonly string[],
): Valeurs | undefined {
  if (!valeurs || champsMasques.length === 0) return valeurs;

  const copie: Record<string, ValeurJson> = { ...valeurs };
  for (const champ of champsMasques) {
    if (champ in copie) copie[champ] = VALEUR_MASQUEE;
  }
  return copie;
}

/** Une entrée telle qu'elle est relue, avant masquage. */
export interface EntreeLue {
  before?: Valeurs | null;
  after?: Valeurs | null;
  sensitiveFields: readonly string[];
}

/**
 * Applique `CA-3` à une entrée relue : les champs sensibles que le lecteur
 * n'a pas le droit de voir sont remplacés par `VALEUR_MASQUEE`.
 *
 * Le masquage est fait **à la lecture**, jamais à l'écriture : un journal qui
 * n'aurait pas conservé l'ancien salaire ne prouverait rien le jour où la
 * question se pose.
 */
export function masquerEntree<T extends EntreeLue>(
  entree: T,
  droits: EffectiveRights | undefined,
): T {
  const aMasquer = entree.sensitiveFields.filter((champ) => !peutLireChampSensible(champ, droits));
  if (aMasquer.length === 0) return entree;

  return {
    ...entree,
    before: masquerValeurs(entree.before ?? undefined, aMasquer) ?? null,
    after: masquerValeurs(entree.after ?? undefined, aMasquer) ?? null,
  };
}
