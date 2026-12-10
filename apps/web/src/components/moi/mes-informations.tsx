'use client';

import {
  MOTIFS_LECTURE_SEULE,
  type ChampMesInformations,
  type EmployeFiche,
  type MesInformations,
  type SectionMesInformations,
} from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useRessource } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api';

/**
 * Mes informations — écran `EMP-ESP-002` (HRP-070, `EXI-ESP-02`).
 *
 * Trois décisions le structurent.
 *
 * **Le formulaire est décrit par le serveur** (`sections`), jamais déduit
 * d'une liste recopiée ici : ce qui s'ouvre à l'écran est exactement ce que
 * la garde acceptera, et une configuration changée hier n'a laissé derrière
 * elle aucune case à corriger dans ce fichier.
 *
 * **Un champ fermé dit pourquoi** (`CA-3`). Il reste **lisible et
 * atteignable au clavier** — `readOnly` et non `disabled` : un champ
 * désactivé sort du parcours de tabulation, et la mention qui l'explique
 * devient inatteignable pour qui n'utilise pas la souris. Elle est donc
 * affichée sous le champ, rattachée par `aria-describedby` (c'est ce que
 * fait `FormField`) et reprise en `title` pour le survol.
 *
 * **Rien ici ne protège quoi que ce soit.** La liste blanche est appliquée
 * au serveur (`HRP-035`, `TST-002`) ; cet écran évite seulement de proposer
 * ce qui serait refusé. C'est la raison pour laquelle on n'envoie que les
 * champs **modifiés** et **modifiables** : un formulaire qui réenverrait tout
 * se ferait refuser en bloc à la première case fermée.
 */
export function MesInformationsEcran(): React.JSX.Element {
  const t = useTranslations('mesInformations');
  const tErreurs = useTranslations('erreurs');

  const [version, setVersion] = React.useState(0);
  // La confirmation vit **au-dessus** du formulaire, que l'enregistrement
  // remonte : portée par lui, elle disparaîtrait au moment même où elle a
  // quelque chose à dire.
  const [succes, setSucces] = React.useState(false);
  const mien = useRessource<MesInformations<EmployeFiche>>('/moi/informations', version);

  if (mien.chargement) return <p role="status">{t('chargement')}</p>;

  if (!mien.valeur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {tErreurs(mien.erreur ?? 'INTERNAL_ERROR')}
      </p>
    );
  }

  return (
    <>
      {succes ? (
        <p role="status" className="mb-4 text-sm font-medium">
          {t('enregistre')}
        </p>
      ) : null}

      <Formulaire
        // Clé de remontage plutôt qu'un effet de synchronisation : l'état de
        // saisie naît de la réponse, et un effet qui le recopierait écraserait
        // la frappe en cours (`HRP-039`).
        key={version}
        donnees={mien.valeur}
        enregistre={() => {
          setSucces(true);
          setVersion((precedente) => precedente + 1);
        }}
        oublierLeSucces={() => setSucces(false)}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Le formulaire
// ---------------------------------------------------------------------------

function Formulaire({
  donnees,
  enregistre,
  oublierLeSucces,
}: {
  donnees: MesInformations<EmployeFiche>;
  enregistre: () => void;
  oublierLeSucces: () => void;
}): React.JSX.Element {
  const t = useTranslations('mesInformations');
  const tErreurs = useTranslations('erreurs');

  const [saisie, setSaisie] = React.useState<Record<string, string>>({});
  const [refus, setRefus] = React.useState<Record<string, string>>({});
  const [general, setGeneral] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const modifiables = donnees.sections.flatMap((section) =>
    section.champs.filter((champ) => champ.modifiable),
  );
  const personnalises = new Set(
    donnees.sections
      .filter((section) => section.id === 'personnalises')
      .flatMap((section) => section.champs.map((champ) => champ.cle)),
  );

  const soumettre = async (evenement: React.FormEvent): Promise<void> => {
    evenement.preventDefault();
    setEnCours(true);
    setRefus({});
    setGeneral(null);
    oublierLeSucces();

    const corps: Record<string, unknown> = {};
    const valeursPersonnalisees: Record<string, unknown> = {};
    for (const champ of modifiables) {
      const valeur = saisie[champ.cle];
      if (valeur === undefined) continue;
      // Un champ vidé **efface** la valeur : `null` et non la chaîne vide,
      // que le serveur stockerait telle quelle.
      const propre = valeur.trim() === '' ? null : valeur;
      if (personnalises.has(champ.cle)) valeursPersonnalisees[champ.cle] = propre;
      else corps[champ.cle] = propre;
    }
    if (Object.keys(valeursPersonnalisees).length > 0) {
      corps['champsPersonnalises'] = valeursPersonnalisees;
    }

    try {
      await apiFetch('/moi/informations', { method: 'PATCH', body: corps });
      setSaisie({});
      enregistre();
    } catch (cause) {
      const parChamp: Record<string, string> = {};
      if (cause instanceof ApiError) {
        for (const detail of cause.details ?? []) {
          if (detail.field && !parChamp[detail.field]) parChamp[detail.field] = t('erreurs.saisie');
        }
        setGeneral(Object.keys(parChamp).length > 0 ? null : tErreurs(cause.code));
      } else {
        setGeneral(tErreurs('INTERNAL_ERROR'));
      }
      setRefus(parChamp);
    } finally {
      setEnCours(false);
    }
  };

  return (
    <form
      className="space-y-6"
      onSubmit={(evenement) => {
        void soumettre(evenement);
      }}
    >
      {general ? (
        <p role="alert" className="text-destructive text-sm">
          {general}
        </p>
      ) : null}
      {modifiables.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucunChampModifiable')}</p>
      ) : null}

      {donnees.sections.map((section) => (
        <Section
          key={section.id}
          section={section}
          donnees={donnees}
          saisie={saisie}
          refus={refus}
          changer={(cle, valeur) => setSaisie((avant) => ({ ...avant, [cle]: valeur }))}
        />
      ))}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={enCours || modifiables.length === 0}>
          {t('enregistrer')}
        </Button>
        <Link className="text-sm underline" href="/moi">
          {t('retour')}
        </Link>
      </div>
    </form>
  );
}

function Section({
  section,
  donnees,
  saisie,
  refus,
  changer,
}: {
  section: SectionMesInformations;
  donnees: MesInformations<EmployeFiche>;
  saisie: Record<string, string>;
  refus: Record<string, string>;
  changer: (cle: string, valeur: string) => void;
}): React.JSX.Element {
  const t = useTranslations('mesInformations');

  return (
    <section aria-labelledby={`section-${section.id}`} className="space-y-3">
      <h2 id={`section-${section.id}`} className="text-sm font-semibold">
        {t(`sections.${section.id}`)}
      </h2>

      <div className="grid gap-4 md:grid-cols-2">
        {section.champs.map((champ) => (
          <Champ
            key={champ.cle}
            champ={champ}
            valeur={saisie[champ.cle] ?? valeurDe(champ, donnees, t)}
            erreur={refus[champ.cle]}
            changer={changer}
          />
        ))}
      </div>
    </section>
  );
}

function Champ({
  champ,
  valeur,
  erreur,
  changer,
}: {
  champ: ChampMesInformations;
  valeur: string;
  erreur: string | undefined;
  changer: (cle: string, valeur: string) => void;
}): React.JSX.Element {
  const t = useTranslations('mesInformations');
  const libelle = champ.libelle ?? t(`champs.${champ.cle}`);
  // `CA-3` — la mention vit sous le champ, et non dans un seul `title` que
  // seule la souris atteindrait.
  const mention = champ.modifiable
    ? undefined
    : t(`motifs.${champ.motif ?? MOTIFS_LECTURE_SEULE.RESERVE_RH}`);

  const commun = {
    name: champ.cle,
    value: valeur,
    ...(mention ? { title: mention } : {}),
  };

  return (
    <FormField
      id={`champ-${champ.cle}`}
      label={libelle}
      {...(mention ? { hint: mention } : {})}
      {...(erreur ? { error: erreur } : {})}
      required={champ.obligatoire && champ.modifiable}
    >
      {champ.modifiable && champ.type === 'LIST' ? (
        <select
          {...commun}
          className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
          onChange={(evenement) => changer(champ.cle, evenement.target.value)}
        >
          <option value="">{t('sansValeur')}</option>
          {champ.valeursPossibles.map((possible) => (
            <option key={possible} value={possible}>
              {possible}
            </option>
          ))}
        </select>
      ) : (
        <Input
          {...commun}
          type={typeHtml(champ)}
          // `readOnly` et non `disabled` : le champ reste lisible, copiable et
          // atteignable au clavier, donc sa mention reste annoncée (`CA-3`).
          readOnly={!champ.modifiable}
          {...(champ.modifiable ? {} : { 'aria-readonly': true })}
          onChange={(evenement) => changer(champ.cle, evenement.target.value)}
        />
      )}
    </FormField>
  );
}

// ---------------------------------------------------------------------------
// Valeurs
// ---------------------------------------------------------------------------

function typeHtml(champ: ChampMesInformations): string {
  if (!champ.modifiable) return 'text';
  if (champ.type === 'DATE') return 'date';
  if (champ.type === 'NUMBER') return 'number';
  if (champ.cle === 'emailPersonnel') return 'email';
  return 'text';
}

/**
 * La valeur affichée d'un champ.
 *
 * Les rattachements viennent du bloc `rattachements` et non du dossier : il
 * ne porte que des identifiants, et `departementId` affiché à son titulaire
 * ne lui apprendrait rien.
 */
function valeurDe(
  champ: ChampMesInformations,
  donnees: MesInformations<EmployeFiche>,
  t: (cle: string) => string,
): string {
  const cle = champ.cle;
  const rattachement = (donnees.rattachements as unknown as Record<string, string | null>)[cle];
  if (rattachement !== undefined) return rattachement ?? '';

  // Minuscules : la convention des clés de traduction, et l'énumération de
  // l'API n'est pas une clé d'interface (`HRP-006`).
  if (cle === 'statut') return t(`statuts.${donnees.employe.statut.toLowerCase()}`);

  const personnalise = donnees.employe.champsPersonnalises[cle];
  if (personnalise !== undefined) return personnalise === null ? '' : String(personnalise);

  const standard = (donnees.employe as unknown as Record<string, unknown>)[cle];
  return standard === null || standard === undefined ? '' : String(standard);
}
