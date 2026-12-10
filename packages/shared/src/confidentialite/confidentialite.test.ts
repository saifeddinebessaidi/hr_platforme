import { describe, expect, it } from 'vitest';
import {
  CHAMPS_ANONYMISES,
  REFUS_DEJA_ANONYMISE,
  REFUS_DOSSIER_NON_PARTI,
  anonymiserCompte,
  anonymiserDossier,
  anonymisationSchema,
  confirmationValide,
  refusAnonymisation,
  suffixeAnonyme,
  type DossierAAnonymiser,
} from './anonymisation';
import {
  DELAI_REPONSE_JOURS,
  STATUTS_DEMANDE_ACCES,
  STATUTS_DEMANDE_CLOS,
  STATUTS_DEMANDE_OUVERTS,
  creationDemandeSchema,
  delaiEnJours,
  demandeClose,
  demandeEnRetard,
  majDemandeSchema,
  traitementExige,
} from './demandes';
import { SECTIONS_EXPORT, nomFichierExportPersonnel } from './export-personnel';
import {
  CATEGORIES,
  CATEGORIES_RETENTION,
  DUREES_INDICATIVES,
  MOIS_MAX,
  MOIS_MIN,
  coupurePour,
  majRetentionSchema,
  totalDuRapport,
} from './retention';

// ---------------------------------------------------------------------------
// Rétention
// ---------------------------------------------------------------------------

describe('registre des catégories de rétention', () => {
  it('définit chaque catégorie déclarée, et aucune autre', () => {
    expect(Object.keys(CATEGORIES).sort()).toEqual([...CATEGORIES_RETENTION].sort());

    for (const code of CATEGORIES_RETENTION) {
      expect(CATEGORIES[code].code).toBe(code);
    }
  });

  it('n’anonymise que le dossier employé — les autres catégories effacent', () => {
    const anonymisees = CATEGORIES_RETENTION.filter(
      (code) => CATEGORIES[code].traitement === 'ANONYMISER',
    );

    // `CA-3` : supprimer le dossier aurait emporté congés et évaluations.
    expect(anonymisees).toEqual(['dossier_employe']);
  });

  it('attend le départ exactement là où un solde se recalculerait', () => {
    // Un congé purgé sous les pieds d'une personne encore là lui rendrait des
    // jours : le solde est la somme de **tous** ses mouvements (`HRP-058`).
    expect(CATEGORIES.conges.attendLeDepart).toBe(true);
    // Une évaluation ne se soustrait de rien : elle part à l'échéance de sa
    // campagne, la personne fût-elle encore là.
    expect(CATEGORIES.evaluations.attendLeDepart).toBe(false);
    expect(CATEGORIES.journal_audit.attendLeDepart).toBe(false);
  });

  it('donne au journal d’audit une durée qui n’est dérivée d’aucune autre — CA-5', () => {
    expect(DUREES_INDICATIVES.journal_audit).toBe(60);
    // Les journaux techniques sont du bruit d'exploitation, pas un acte de
    // gestion : la durée n'est pas la même, et c'est tout l'intérêt.
    expect(DUREES_INDICATIVES.journaux_techniques).toBe(12);
  });
});

describe('coupurePour', () => {
  it('recule de mois civils, et non d’un nombre de jours', () => {
    const coupure = coupurePour(60, new Date('2026-03-31T10:00:00.000Z'));
    expect(coupure?.toISOString()).toBe('2021-03-31T00:00:00.000Z');
  });

  it('ne rend aucune coupure quand la catégorie n’est pas réglée', () => {
    // Rien n'est réglé, donc **rien ne se purge** : une entreprise qui n'a
    // rien décidé ne doit rien perdre.
    expect(coupurePour(null, new Date('2026-03-31T10:00:00.000Z'))).toBeNull();
  });
});

describe('majRetentionSchema', () => {
  it('accepte une durée nulle — c’est la désactivation explicite', () => {
    expect(majRetentionSchema.parse({ categorie: 'conges', mois: null }).mois).toBeNull();
  });

  it('refuse zéro, qui purgerait le jour même', () => {
    expect(majRetentionSchema.safeParse({ categorie: 'conges', mois: 0 }).success).toBe(false);
    expect(majRetentionSchema.safeParse({ categorie: 'conges', mois: MOIS_MIN }).success).toBe(
      true,
    );
    expect(majRetentionSchema.safeParse({ categorie: 'conges', mois: MOIS_MAX + 1 }).success).toBe(
      false,
    );
  });

  it('refuse une catégorie inventée plutôt que de l’ignorer', () => {
    expect(majRetentionSchema.safeParse({ categorie: 'salaires', mois: 12 }).success).toBe(false);
  });
});

describe('totalDuRapport', () => {
  it('additionne les lignes de toutes les catégories — CA-1', () => {
    expect(
      totalDuRapport([
        { categorie: 'conges', traitement: 'SUPPRIMER', coupure: '2021-01-01', lignes: 4 },
        { categorie: 'journal_audit', traitement: 'SUPPRIMER', coupure: null, lignes: 0 },
        { categorie: 'documents', traitement: 'SUPPRIMER', coupure: '2021-01-01', lignes: 7 },
      ]),
    ).toBe(11);
  });
});

// ---------------------------------------------------------------------------
// Anonymisation
// ---------------------------------------------------------------------------

const PARTI: DossierAAnonymiser = {
  id: '01930000-0000-7000-8000-00000000abcd',
  employeeNumber: 'E-042',
  status: 'LEFT',
  anonymizedAt: null,
};

describe('refusAnonymisation', () => {
  it('ouvre le geste sur un dossier parti', () => {
    expect(refusAnonymisation(PARTI)).toBeNull();
  });

  it('refuse un dossier encore en poste — CA-7', () => {
    expect(refusAnonymisation({ ...PARTI, status: 'ACTIVE' })).toBe(REFUS_DOSSIER_NON_PARTI);
    expect(refusAnonymisation({ ...PARTI, status: 'NOTICE' })).toBe(REFUS_DOSSIER_NON_PARTI);
  });

  it('dit « déjà fait » avant « pas parti » : un dossier anonymisé est forcément parti', () => {
    expect(refusAnonymisation({ ...PARTI, anonymizedAt: new Date() })).toBe(REFUS_DEJA_ANONYMISE);
  });
});

describe('confirmationValide — CA-4', () => {
  it('attend le matricule du dossier, à la casse et aux espaces près', () => {
    expect(confirmationValide(PARTI, ' e-042 ')).toBe(true);
    expect(confirmationValide(PARTI, 'E-043')).toBe(false);
    expect(confirmationValide(PARTI, '')).toBe(false);
  });

  it('refuse une confirmation vide au schéma, avant même de comparer', () => {
    expect(anonymisationSchema.safeParse({ confirmation: '   ' }).success).toBe(false);
    expect(anonymisationSchema.safeParse({ confirmation: 'E-042', force: true }).success).toBe(
      false,
    );
  });
});

describe('anonymiserDossier', () => {
  const remplacement = anonymiserDossier(PARTI.id);

  it('remplace exactement les champs déclarés, et rien d’autre', () => {
    expect(Object.keys(remplacement).sort()).toEqual([...CHAMPS_ANONYMISES].sort());
  });

  it('laisse hors de sa portée ce qui fait les agrégats — CA-3', () => {
    for (const conserve of [
      'departmentId',
      'siteId',
      'gradeId',
      'managerId',
      'hireDate',
      'departureDate',
      'status',
      'jobTitle',
      'workPattern',
    ]) {
      expect(CHAMPS_ANONYMISES).not.toContain(conserve);
    }
  });

  it('rend des valeurs uniques par dossier : deux anonymisations cohabitent', () => {
    const autre = anonymiserDossier('01930000-0000-7000-8000-00000000dcba');

    expect(remplacement.employeeNumber).not.toBe(autre.employeeNumber);
    expect(remplacement.workEmail).not.toBe(autre.workEmail);
  });

  it('pose une adresse à laquelle aucun courriel ne peut partir', () => {
    expect(remplacement.workEmail.endsWith('@anonyme.invalid')).toBe(true);
    // Le compte applicatif suit le dossier : laisser l'adresse de connexion
    // aurait rendu la personne identifiable d'un `SELECT` sur `app_user`.
    expect(anonymiserCompte(PARTI.id).email).toBe(remplacement.workEmail);
  });

  it('vide les champs personnalisés au lieu de les trier', () => {
    // Un champ personnalisé peut tout porter (`HRP-035`) : personne ne peut
    // dire, entreprise par entreprise, lequel est identifiant.
    expect(remplacement.customFields).toEqual({});
  });

  it('tire le suffixe de la queue de l’identifiant, jamais de sa tête', () => {
    // La tête d'un UUID v7 est un horodatage : tout un import CSV la partage,
    // et deux matricules anonymes identiques auraient buté sur l'unicité.
    expect(suffixeAnonyme(PARTI.id)).toBe('800000000ABCD'.slice(-12));
    expect(suffixeAnonyme(PARTI.id)).toHaveLength(12);
  });
});

// ---------------------------------------------------------------------------
// Registre des demandes — CA-6
// ---------------------------------------------------------------------------

describe('statuts de demande', () => {
  it('dérive les statuts ouverts des statuts clos, et jamais à côté', () => {
    expect([...STATUTS_DEMANDE_OUVERTS, ...STATUTS_DEMANDE_CLOS].sort()).toEqual(
      [...STATUTS_DEMANDE_ACCES].sort(),
    );
  });

  it('exige un traitement écrit pour fermer, et pour fermer seulement', () => {
    expect(traitementExige('TRAITEE')).toBe(true);
    expect(traitementExige('REFUSEE')).toBe(true);
    expect(traitementExige('EN_COURS')).toBe(false);
    expect(demandeClose('RECUE')).toBe(false);
  });

  it('refuse un traitement d’un mot', () => {
    expect(majDemandeSchema.safeParse({ statut: 'TRAITEE', traitement: 'ok' }).success).toBe(false);
    expect(
      majDemandeSchema.safeParse({ statut: 'TRAITEE', traitement: 'Export remis en main propre.' })
        .success,
    ).toBe(true);
  });
});

describe('creationDemandeSchema', () => {
  const valide = {
    employeId: '01930000-0000-7000-8000-00000000abcd',
    type: 'ACCES' as const,
    demandeur: 'Sophie Durand',
    recueLe: '2026-11-02',
  };

  it('prend la date de réception et ne l’horodate pas elle-même', () => {
    expect(creationDemandeSchema.parse(valide).recueLe).toBe('2026-11-02');
  });

  it('refuse tout autre champ plutôt que de l’ignorer', () => {
    expect(creationDemandeSchema.safeParse({ ...valide, statut: 'TRAITEE' }).success).toBe(false);
  });
});

describe('delaiEnJours', () => {
  it('compte en jours civils, pas en heures', () => {
    const recue = new Date('2026-11-01T23:30:00.000Z');
    const repondue = new Date('2026-11-02T01:00:00.000Z');

    expect(delaiEnJours(recue, repondue, new Date('2026-12-01T00:00:00.000Z'))).toBe(1);
  });

  it('court jusqu’à aujourd’hui tant que rien n’a été répondu', () => {
    expect(
      delaiEnJours(
        new Date('2026-11-01T00:00:00.000Z'),
        null,
        new Date('2026-12-07T00:00:00.000Z'),
      ),
    ).toBe(36);
  });
});

describe('demandeEnRetard', () => {
  it('ne déclare en retard qu’une demande encore ouverte', () => {
    expect(demandeEnRetard('RECUE', DELAI_REPONSE_JOURS + 1)).toBe(true);
    expect(demandeEnRetard('RECUE', DELAI_REPONSE_JOURS)).toBe(false);
    // Traitée tardivement : le travail est fait, c'est le délai qui le dit.
    expect(demandeEnRetard('TRAITEE', DELAI_REPONSE_JOURS + 90)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Export personnel — CA-8
// ---------------------------------------------------------------------------

describe('export personnel', () => {
  it('déclare les cinq sections que CA-8 énumère', () => {
    expect(SECTIONS_EXPORT).toEqual([
      'informations',
      'conges',
      'evaluations',
      'documents',
      'acces',
    ]);
  });

  it('nomme le fichier par le matricule, jamais par le nom', () => {
    expect(nomFichierExportPersonnel('E-042', '2026-12-07')).toBe(
      'donnees-personnelles-E-042-2026-12-07.json',
    );
    // Un matricule importé peut porter n'importe quoi : le nom de fichier ne
    // doit pas pouvoir sortir de son dossier.
    expect(nomFichierExportPersonnel('../../etc/passwd', '2026-12-07')).toBe(
      'donnees-personnelles-------etc-passwd-2026-12-07.json',
    );
  });
});
