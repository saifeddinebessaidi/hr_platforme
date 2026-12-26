'use client';

import { cleLibelle } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

export interface OptionListe {
  value: string;
  label: string;
}

/** Valeur interne : jamais transmise à l'appelant. */
const AJOUTER = '__ajouter__';

/**
 * Liste déroulante avec « Ajouter… » en dernière ligne.
 *
 * On choisit d'abord, on n'écrit que ce qui manque ; et ce qu'on écrit est
 * comparé à l'existant — accents, casse et espaces indifférents — avant de
 * partir. Le serveur refuse le doublon de son côté : ici, on évite l'aller-
 * retour et on dit lequel existe déjà.
 */
export function SelecteurAjout({
  id,
  value,
  options,
  onChange,
  onAjouter,
  dejaPris = [],
  placeholder,
  libelleAjouter,
  disabled = false,
  ...aria
}: {
  id?: string;
  value: string;
  options: readonly OptionListe[];
  onChange: (valeur: string) => void;
  /** Reçoit un libellé nettoyé, absent de la liste. Absent : on ne peut que choisir. */
  onAjouter?: ((libelle: string) => void | Promise<void>) | undefined;
  /** Libellés indisponibles qui ne figurent pas dans `options` (déjà créés, archivés). */
  dejaPris?: readonly string[];
  placeholder?: string | undefined;
  libelleAjouter?: string;
  disabled?: boolean;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  'aria-required'?: boolean;
  'aria-label'?: string;
}): React.JSX.Element {
  const t = useTranslations('selecteur');
  const [nouveau, setNouveau] = React.useState<string | null>(null);
  const [doublon, setDoublon] = React.useState<string | null>(null);
  const messageId = `${id ?? 'selecteur'}-doublon`;

  if (nouveau !== null) {
    const valider = (): void => {
      const libelle = nouveau.trim().replace(/\s+/g, ' ');
      if (libelle === '') return;
      const cle = cleLibelle(libelle);
      const existant = dejaPris.find((nom) => cleLibelle(nom) === cle);
      if (existant !== undefined) {
        setDoublon(existant);
        return;
      }
      // Réécrire ce que la liste propose revient à le choisir.
      const proposee = options.find((option) => cleLibelle(option.label) === cle);
      if (proposee) {
        setNouveau(null);
        onChange(proposee.value);
        return;
      }
      setNouveau(null);
      void onAjouter?.(libelle);
    };

    return (
      <div className="space-y-1.5">
        <div className="flex gap-2">
          <Input
            id={id}
            autoFocus
            value={nouveau}
            placeholder={t('nouvelleValeur')}
            aria-label={aria['aria-label']}
            aria-invalid={doublon !== null || undefined}
            aria-describedby={doublon !== null ? messageId : aria['aria-describedby']}
            onChange={(evenement) => {
              setNouveau(evenement.target.value);
              setDoublon(null);
            }}
            onKeyDown={(evenement) => {
              // Entrée ajoute la valeur, et n'envoie pas le formulaire autour.
              if (evenement.key === 'Enter') {
                evenement.preventDefault();
                valider();
              }
            }}
          />
          <Button type="button" onClick={valider} disabled={nouveau.trim() === ''}>
            {t('ajouter')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setNouveau(null);
              setDoublon(null);
            }}
          >
            {t('annuler')}
          </Button>
        </div>
        {doublon !== null ? (
          <p id={messageId} role="alert" className="text-destructive-on-surface text-xs">
            {t('existeDeja', { nom: doublon })}
          </p>
        ) : null}
      </div>
    );
  }

  // Une valeur posée hors liste (ajoutée à l'instant, ou ancienne) reste lisible.
  const absente = value !== '' && !options.some((option) => option.value === value);

  return (
    <Select
      id={id}
      value={value}
      disabled={disabled}
      {...aria}
      onChange={(evenement) => {
        if (evenement.target.value === AJOUTER) setNouveau('');
        else onChange(evenement.target.value);
      }}
    >
      <option value="">{placeholder ?? t('choisir')}</option>
      {absente ? <option value={value}>{value}</option> : null}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
      {onAjouter ? <option value={AJOUTER}>{libelleAjouter ?? t('ajouterAutre')}</option> : null}
    </Select>
  );
}
