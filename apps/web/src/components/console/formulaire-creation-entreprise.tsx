'use client';

import {
  AVERTISSEMENT_IDENTIFIANT_LEGAL,
  PAYS,
  creerEntrepriseSchema,
  nomDuPays,
  paysDepuisSaisie,
  slugDepuisNom,
  type EntrepriseCreee,
} from '@hrp/shared';
import { Building2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';

/**
 * Écran `OPS-CMP-002` — création d'une entreprise cliente (HRP-020).
 *
 * Le formulaire ne demande **aucun mot de passe**, et n'en affiche aucun : le
 * Propriétaire choisit le sien depuis l'invitation. C'est la règle du ticket,
 * et elle se lit ici en creux — il n'y a pas de champ à désactiver, il n'y en
 * a simplement pas.
 */

type Saisie = {
  nom: string;
  slug: string;
  identifiantLegal: string;
  pays: string;
  fuseau: string;
  devise: string;
  emailProprietaire: string;
};

/** Fuseaux connus du moteur. Vide sur un navigateur qui ne les expose pas. */
function fuseauxConnus(): readonly string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (cle: string) => string[] };
  try {
    return intl.supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
}

const VIDE: Saisie = {
  nom: '',
  slug: '',
  identifiantLegal: '',
  pays: '',
  fuseau: '',
  devise: '',
  emailProprietaire: '',
};

export function FormulaireCreationEntreprise({
  onCreee,
}: {
  onCreee?: (entreprise: EntrepriseCreee) => void;
}): React.JSX.Element {
  const t = useTranslations('console.creation');
  const tErreurs = useTranslations('erreurs');
  const langue = useLocale();

  const [saisie, setSaisie] = React.useState<Saisie>(VIDE);
  /**
   * Ce que l'opérateur tape dans le champ pays — un nom ou un code. Le code
   * ISO n'est retenu (`saisie.pays`) qu'une fois la saisie sans ambiguïté, et
   * il pré-remplit alors devise et fuseau, qui restent modifiables : une
   * suggestion, pas une règle (voir `PAYS`).
   */
  const [paysSaisi, setPaysSaisi] = React.useState('');
  const pays = React.useMemo(
    () =>
      PAYS.map((entree) => ({ code: entree.code, nom: nomDuPays(entree.code, langue) })).sort(
        (a, b) => a.nom.localeCompare(b.nom, langue),
      ),
    [langue],
  );
  const fuseaux = React.useMemo(() => fuseauxConnus(), []);
  const slugPropose = slugDepuisNom(saisie.nom);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [erreursChamps, setErreursChamps] = React.useState<Record<string, string>>({});
  const [enCours, setEnCours] = React.useState(false);
  const [creee, setCreee] = React.useState<EntrepriseCreee | null>(null);

  /**
   * Avertissement de doublon d'identifiant légal (`CA-5`).
   *
   * Tant qu'il est posé, le bouton principal **confirme** au lieu de créer :
   * l'opérateur ne peut pas confirmer sans avoir lu, puisque le libellé change.
   */
  const [doublon, setDoublon] = React.useState<string | null>(null);

  const champ = (cle: keyof Saisie): ((valeur: string) => void) => {
    return (valeur) => {
      setSaisie((precedent) => ({ ...precedent, [cle]: valeur }));
      // Toute modification annule la confirmation : confirmer un doublon puis
      // changer le pays reviendrait à créer autre chose que ce qui a été vu.
      setDoublon(null);
    };
  };

  function choisirPays(texte: string): void {
    setPaysSaisi(texte);
    setDoublon(null);
    const trouve = paysDepuisSaisie(texte, langue);
    setSaisie((precedent) =>
      trouve
        ? { ...precedent, pays: trouve.code, devise: trouve.devise, fuseau: trouve.fuseau }
        : { ...precedent, pays: '' },
    );
  }

  async function soumettre(evenement: React.FormEvent<HTMLFormElement>): Promise<void> {
    evenement.preventDefault();
    setErreur(null);
    setErreursChamps({});

    // Sans identifiant saisi, l'API le tire du nom ; un nom sans lettre
    // latine n'en donne aucun, et il faut alors le saisir.
    if (!saisie.slug.trim() && !slugPropose) {
      setErreursChamps({ slug: t('erreurSlugASaisir') });
      setErreur(t('erreurSaisie'));
      return;
    }

    const valide = creerEntrepriseSchema.safeParse({
      ...saisie,
      confirmerIdentifiantLegalExistant: doublon !== null,
    });

    if (!valide.success) {
      const champs: Record<string, string> = {};
      for (const probleme of valide.error.issues) {
        const nom = probleme.path.map(String).join('.');
        if (nom) champs[nom] = t('erreurSaisie');
      }
      setErreursChamps(champs);
      setErreur(t('erreurSaisie'));
      return;
    }

    setEnCours(true);
    try {
      const entreprise = await apiFetch<EntrepriseCreee>('/console/entreprises', {
        method: 'POST',
        body: valide.data,
      });

      setCreee(entreprise);
      setSaisie(VIDE);
      setPaysSaisi('');
      setDoublon(null);
      onCreee?.(entreprise);
    } catch (cause) {
      const avertissement = avertissementDeDoublon(cause);
      if (avertissement !== null) {
        setDoublon(avertissement);
        setErreur(t('avertissementDoublon', { pays: avertissement }));
      } else {
        setErreur(messageDErreur(cause, { t, tErreurs }));
      }
    } finally {
      setEnCours(false);
    }
  }

  return (
    <div className="space-y-6">
      {creee ? (
        <div
          role="status"
          className="border-border bg-muted/40 space-y-1 rounded-md border px-4 py-3 text-sm"
        >
          <p className="font-medium">{t('succesTitre')}</p>
          <p>{t('succes', { nom: creee.nom, email: creee.proprietaire.email })}</p>
        </div>
      ) : null}

      <form onSubmit={soumettre} noValidate className="space-y-6">
        {erreur ? (
          <p
            role="alert"
            className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
          >
            {erreur}
          </p>
        ) : null}

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold">{t('sectionEntreprise')}</legend>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="nom" label={t('nom')} required error={erreursChamps['nom']}>
              <Input
                name="nom"
                value={saisie.nom}
                onChange={(evenement) => champ('nom')(evenement.target.value)}
                disabled={enCours}
              />
            </FormField>

            <FormField
              id="slug"
              label={t('slug')}
              hint={slugPropose ? t('aideSlugPropose', { slug: slugPropose }) : t('aideSlug')}
              error={erreursChamps['slug']}
            >
              <Input
                name="slug"
                placeholder={slugPropose}
                value={saisie.slug}
                onChange={(evenement) => champ('slug')(evenement.target.value)}
                disabled={enCours}
              />
            </FormField>

            <FormField
              id="identifiantLegal"
              label={t('identifiantLegal')}
              hint={t('aideIdentifiantLegal')}
              required
              error={erreursChamps['identifiantLegal']}
            >
              <Input
                name="identifiantLegal"
                value={saisie.identifiantLegal}
                onChange={(evenement) => champ('identifiantLegal')(evenement.target.value)}
                disabled={enCours}
              />
            </FormField>

            <FormField
              id="pays"
              label={t('pays')}
              hint={t('aidePays')}
              required
              error={erreursChamps['pays']}
            >
              <Input
                name="pays"
                list="pays-connus"
                autoComplete="off"
                value={paysSaisi}
                onChange={(evenement) => choisirPays(evenement.target.value)}
                disabled={enCours}
              />
            </FormField>
            <datalist id="pays-connus">
              {pays.map((entree) => (
                <option key={entree.code} value={entree.nom} label={entree.code} />
              ))}
            </datalist>

            <FormField
              id="fuseau"
              label={t('fuseau')}
              hint={t('aideFuseau')}
              required
              error={erreursChamps['fuseau']}
            >
              <Input
                name="fuseau"
                list="fuseaux-connus"
                autoComplete="off"
                value={saisie.fuseau}
                onChange={(evenement) => champ('fuseau')(evenement.target.value)}
                disabled={enCours}
              />
            </FormField>
            <datalist id="fuseaux-connus">
              {fuseaux.map((fuseau) => (
                <option key={fuseau} value={fuseau} />
              ))}
            </datalist>

            <FormField
              id="devise"
              label={t('devise')}
              hint={t('aideDevise')}
              required
              error={erreursChamps['devise']}
            >
              <Input
                name="devise"
                maxLength={3}
                value={saisie.devise}
                onChange={(evenement) => champ('devise')(evenement.target.value)}
                disabled={enCours}
              />
            </FormField>
          </div>
        </fieldset>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold">{t('sectionProprietaire')}</legend>

          <FormField
            id="emailProprietaire"
            label={t('emailProprietaire')}
            hint={t('aideProprietaire')}
            required
            error={erreursChamps['emailProprietaire']}
          >
            <Input
              name="emailProprietaire"
              type="email"
              autoComplete="off"
              value={saisie.emailProprietaire}
              onChange={(evenement) => champ('emailProprietaire')(evenement.target.value)}
              disabled={enCours}
            />
          </FormField>
        </fieldset>

        <Button type="submit" disabled={enCours}>
          <Building2 aria-hidden="true" />
          {enCours ? t('creationEnCours') : doublon !== null ? t('confirmerDoublon') : t('creer')}
        </Button>
      </form>
    </div>
  );
}

/** Pays des homonymes quand l'API demande une confirmation (`CA-5`), sinon `null`. */
function avertissementDeDoublon(cause: unknown): string | null {
  if (!(cause instanceof ApiError) || cause.code !== 'CONFLICT') return null;

  const detail = cause.details?.find((entree) => entree.rule === AVERTISSEMENT_IDENTIFIANT_LEGAL);
  if (!detail) return null;

  return String(detail.params?.['pays'] ?? '');
}

type Traduire = (cle: string) => string;

function messageDErreur(
  cause: unknown,
  { t, tErreurs }: { t: Traduire; tErreurs: Traduire },
): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  if (cause.code === 'CONFLICT') {
    const pays = cause.details?.some((entree) => entree.rule === 'deja-utilise-dans-ce-pays');
    return pays ? t('erreurDoublonPays') : tErreurs('CONFLICT');
  }
  if (cause.code === 'VALIDATION_FAILED') return t('erreurSaisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
