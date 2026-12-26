'use client';

import { PAYS, cleLibelle, fuseauxDuPays, nomDuPays, villesDuPays } from '@hrp/shared';
import { useLocale, useTranslations } from 'next-intl';
import * as React from 'react';
import { SelecteurAjout } from '@/components/common/selecteur-ajout';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

/** Attributs posés par `FormField` sur son contrôle. */
interface Controle {
  id?: string;
  name?: string;
  disabled?: boolean;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  'aria-required'?: boolean;
}

const JAMAIS = (): (() => void) => () => undefined;

/**
 * Faux au rendu serveur et au premier rendu client, vrai ensuite.
 *
 * Les noms viennent d'`Intl`, dont les données diffèrent entre Node et le
 * navigateur : les rendre au serveur faisait échouer l'hydratation.
 */
function useMonte(): boolean {
  return React.useSyncExternalStore(
    JAMAIS,
    () => true,
    () => false,
  );
}

/** Tous les pays, par nom. La valeur est le code ISO à deux lettres. */
export function SelecteurPays({
  value,
  onChange,
  ...controle
}: Controle & { value: string; onChange: (code: string) => void }): React.JSX.Element {
  const t = useTranslations('selecteur');
  const langue = useLocale();
  const monte = useMonte();
  const pays = React.useMemo(
    () =>
      (monte ? PAYS : [])
        .map(({ code }) => ({ code, nom: nomDuPays(code, langue) }))
        .sort((a, b) => a.nom.localeCompare(b.nom, langue)),
    [langue, monte],
  );
  // D'anciens dossiers portent un nom en toutes lettres : il reste affiché.
  const inconnu = value !== '' && !pays.some((entree) => entree.code === value);

  return (
    <Select value={value} onChange={(evenement) => onChange(evenement.target.value)} {...controle}>
      <option value="">{t('choisirPays')}</option>
      {inconnu ? <option value={value}>{value}</option> : null}
      {pays.map((entree) => (
        <option key={entree.code} value={entree.code}>
          {entree.nom}
        </option>
      ))}
    </Select>
  );
}

/** Les villes du pays choisi, plus celles déjà utilisées, plus « Ajouter ». */
export function SelecteurVille({
  pays,
  value,
  onChange,
  connues = [],
  ...controle
}: Omit<Controle, 'name'> & {
  pays: string;
  value: string;
  onChange: (ville: string) => void;
  connues?: readonly string[];
}): React.JSX.Element {
  const t = useTranslations('selecteur');
  const villes = React.useMemo(() => {
    const parCle = new Map<string, string>();
    for (const ville of [...villesDuPays(pays), ...connues]) {
      if (ville && !parCle.has(cleLibelle(ville))) parCle.set(cleLibelle(ville), ville);
    }
    return [...parCle.values()].sort((a, b) => a.localeCompare(b, 'fr'));
  }, [pays, connues]);

  return (
    <SelecteurAjout
      value={value}
      options={villes.map((ville) => ({ value: ville, label: ville }))}
      onChange={onChange}
      onAjouter={onChange}
      libelleAjouter={t('ajouterVille')}
      placeholder={pays === '' ? t('paysDAbord') : t('choisirVille')}
      {...controle}
      disabled={controle.disabled === true || pays === ''}
    />
  );
}

/**
 * Le fuseau, **déduit du pays**. Lecture seule quand il n'y en a qu'un ;
 * une courte liste pour les pays qui en ont plusieurs, la capitale en tête.
 */
export function ChampFuseau({
  pays,
  value,
  onChange,
  ...controle
}: Controle & {
  pays: string;
  value: string;
  onChange: (fuseau: string) => void;
}): React.JSX.Element {
  const fuseaux = fuseauxDuPays(pays);

  if (fuseaux.length <= 1) {
    return <Input readOnly className="bg-muted" {...controle} value={value} />;
  }
  return (
    <Select value={value} onChange={(evenement) => onChange(evenement.target.value)} {...controle}>
      {value !== '' && !fuseaux.includes(value) ? <option value={value}>{value}</option> : null}
      {fuseaux.map((fuseau) => (
        <option key={fuseau} value={fuseau}>
          {fuseau}
        </option>
      ))}
    </Select>
  );
}

/** Les devises des pays du catalogue, sans doublon : « TND — dinar tunisien ». */
export function SelecteurDevise({
  value,
  onChange,
  ...controle
}: Controle & { value: string; onChange: (devise: string) => void }): React.JSX.Element {
  const t = useTranslations('selecteur');
  const langue = useLocale();
  const monte = useMonte();
  const devises = React.useMemo(() => {
    if (!monte) return [];
    const noms = new Intl.DisplayNames([langue], { type: 'currency' });
    return [...new Set(PAYS.map((pays) => pays.devise))]
      .sort()
      .map((code) => ({ code, libelle: `${code} — ${noms.of(code) ?? code}` }));
  }, [langue, monte]);

  return (
    <Select value={value} onChange={(evenement) => onChange(evenement.target.value)} {...controle}>
      {value === '' ? <option value="">{t('choisirDevise')}</option> : null}
      {value !== '' && !devises.some((devise) => devise.code === value) ? (
        <option value={value}>{value}</option>
      ) : null}
      {devises.map((devise) => (
        <option key={devise.code} value={devise.code}>
          {devise.libelle}
        </option>
      ))}
    </Select>
  );
}
