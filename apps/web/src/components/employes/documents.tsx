'use client';

import {
  PERMISSIONS,
  estExpire,
  grouperParCategorie,
  type ConsultationDocument,
  type DocumentFiche,
  type LienSigne,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch, apiTelecharger } from '@/lib/api';
import { dateFr } from '@/lib/format';

/**
 * Écran `EMP-DOC-001` — documents d'un dossier (HRP-045).
 *
 * **Le même composant pour les deux usages** : « mes documents » côté
 * employé, « documents employés » côté RH. Ce qui change n'est pas l'écran
 * mais la liste que le serveur rend — la projection est faite là-bas, et
 * l'écran ne filtre rien.
 *
 * L'historique de consultation n'est proposé qu'au porteur du droit RH : qui
 * a ouvert un document est une information de dossier, pas une information de
 * document.
 *
 * **Rangé par catégorie** (`HRP-073`, `CA-1`), dans l'ordre du catalogue et
 * non celui de l'alphabet : on cherche son contrat avant son diplôme. Une
 * catégorie vide ne s'affiche pas — un titre sans rien dessous se lit comme
 * un document manquant.
 *
 * Un document **expiré est signalé, jamais masqué** (`CA-6`) : une
 * attestation périmée reste la preuve de ce qu'elle atteste.
 */

export function DocumentsEmploye({
  chemin,
  titre,
}: {
  /** `/moi/documents` ou `/employes/<id>/documents`. */
  chemin: string;
  titre?: string;
}): React.JSX.Element {
  const t = useTranslations('documents');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutVoirLHistorique = permissions.has(PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER);

  const documents = useListe<DocumentFiche>(chemin, 0);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [historique, setHistorique] = React.useState<{
    document: DocumentFiche;
    acces: readonly ConsultationDocument[];
  } | null>(null);

  async function telecharger(document: DocumentFiche): Promise<void> {
    setErreur(null);
    try {
      // Le lien s'obtient, puis se suit : c'est l'émission qui est contrôlée
      // et consignée (`CA-3`), pas le téléchargement.
      const lien = await apiFetch<LienSigne>(`/documents/${document.id}/lien`, {
        method: 'POST',
      });
      await apiTelecharger(lien.url, document.nomFichier);
    } catch (cause) {
      setErreur(tErreurs(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR'));
    }
  }

  async function ouvrirLHistorique(document: DocumentFiche): Promise<void> {
    setErreur(null);
    try {
      const acces = await apiFetch<ConsultationDocument[]>(
        `/documents/${document.id}/consultations`,
      );
      setHistorique({ document, acces });
    } catch (cause) {
      setErreur(tErreurs(cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR'));
    }
  }

  if (documents.chargement) return <p role="status">{t('chargement')}</p>;
  if (documents.erreur) return <p role="alert">{tErreurs(documents.erreur)}</p>;

  return (
    <section className="space-y-4">
      {titre ? <h2 className="text-lg font-semibold">{titre}</h2> : null}

      {erreur ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreur}
        </p>
      ) : null}

      {documents.items.length === 0 ? (
        <p>{t('vide')}</p>
      ) : (
        grouperParCategorie(documents.items).map((groupe) => (
          <section
            key={groupe.categorie}
            aria-labelledby={`groupe-${groupe.categorie}`}
            className="space-y-2"
          >
            <h3 id={`groupe-${groupe.categorie}`} className="text-sm font-semibold">
              {t(`categories.${groupe.categorie.toLowerCase()}`)}
            </h3>
            <ul className="space-y-2">
              {groupe.documents.map((document) => (
                <li
                  key={document.id}
                  className="border-border flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
                >
                  <div>
                    <p className="font-medium">{document.titre}</p>
                    <p className="text-muted-foreground text-xs">
                      {/* `CA-1` — la date de dépôt : « lequel est le dernier ? »
                      est la première question qu'on se pose devant deux
                      attestations du même nom. */}
                      {t('deposeLe', { date: dateFr(document.deposeLe) })}
                      {document.sensibilite === 'NORMAL' ? null : (
                        <span className="border-border ml-2 rounded-full border px-2 py-0.5">
                          {t(`sensibilites.${document.sensibilite.toLowerCase()}`)}
                        </span>
                      )}
                      {/*
                    `HRP-046`, CA-3 — un document dépassé le dit, et de combien.
                    Le compte vient du serveur : l'horloge d'un poste mal réglé
                    ferait afficher « expiré » à un document valide.
                  */}
                      {document.joursAvantExpiration === null ? null : (
                        <span
                          className={
                            estExpire(document)
                              ? 'text-destructive-on-surface ml-2 font-medium'
                              : 'ml-2'
                          }
                        >
                          {estExpire(document)
                            ? t('expire', { jours: -document.joursAvantExpiration })
                            : t('expireDans', { jours: document.joursAvantExpiration })}
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void telecharger(document)}
                    >
                      {t('telecharger')}
                    </Button>
                    {peutVoirLHistorique ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => void ouvrirLHistorique(document)}
                      >
                        {t('historique')}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      {/*
        `CA-4` — la liste complète des accès. Elle s'affiche à la demande et
        non en permanence : c'est une vérification, pas une donnée de travail.
      */}
      {historique ? (
        <div className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4 text-sm">
          <h3 className="font-medium">{t('accesDe', { titre: historique.document.titre })}</h3>
          {historique.acces.length === 0 ? (
            <p className="text-muted-foreground">{t('aucunAcces')}</p>
          ) : (
            <ul className="space-y-1">
              {historique.acces.map((acces) => (
                <li key={acces.id} className="text-muted-foreground">
                  {t('acces', {
                    date: dateFr(acces.consulteLe),
                    ip: acces.adresseIp ?? t('ipInconnue'),
                  })}
                </li>
              ))}
            </ul>
          )}
          <Button type="button" variant="ghost" onClick={() => setHistorique(null)}>
            {t('fermer')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
