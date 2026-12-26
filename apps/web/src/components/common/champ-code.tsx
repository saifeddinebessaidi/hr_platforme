'use client';

import type { ProchainCode } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useRessource } from '@/components/common/ressources';
import { Input } from '@/components/ui/input';

/**
 * Le code d'une ligne : attribué par le serveur, jamais saisi.
 *
 * À la création, l'écran **annonce** le prochain code ; c'est l'écriture qui
 * l'attribue, sous verrou. Deux personnes qui créent en même temps voient donc
 * le même code annoncé et en reçoivent deux différents.
 */
export function ChampCode({
  id,
  chemin,
  valeur,
  label,
}: {
  id: string;
  /** `/sites/prochain-code`… Ignoré quand la ligne a déjà son code. */
  chemin: string;
  valeur?: string | undefined;
  label?: string;
}): React.JSX.Element {
  const t = useTranslations('selecteur');
  const annonce = useRessource<ProchainCode>(valeur === undefined ? chemin : null, 0);

  return (
    <FormField id={id} label={label ?? t('code')} hint={t('aideCode')} required>
      <Input readOnly className="bg-muted font-mono" value={valeur ?? annonce.valeur?.code ?? ''} />
    </FormField>
  );
}
