import type * as React from 'react';
import { AttendreDroits } from '@/components/layout/attendre-droits';

export default function RapportsLayout({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <AttendreDroits>{children}</AttendreDroits>;
}
