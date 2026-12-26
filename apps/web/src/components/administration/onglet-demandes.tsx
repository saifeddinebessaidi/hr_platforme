'use client';

import {
  PERMISSIONS,
  STATUTS_DEMANDE_ACCES,
  TYPES_DEMANDE_ACCES,
  demandeClose,
  traitementExige,
  type ApercuAnonymisation,
  type DemandeAcces,
  type EmployeFiche,
  type LienSigne,
  type ResumeExportPersonnel,
  type StatutDemandeAcces,
  type TypeDemandeAcces,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { BandeauActions } from '@/components/organisation/elements';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch, apiTelecharger } from '@/lib/api';
import { dateFr } from '@/lib/format';
import {
  messageDErreur,
  phraseDeRefusAnonymisation,
  useActions,
  useListe,
} from './confidentialite-commun';

/**
 * Onglet « Demandes d'accès » de `CFG-PRV-001` (`HRP-099`, `CA-2`, `CA-4`,
 * `CA-6`, `CA-7`).
 *
 * **L'export part de la demande enregistrée et de rien d'autre.** Il n'existe
 * pas de bouton « exporter les données de quelqu'un » : c'est la demande qui
 * fixe le périmètre, si bien que `CA-2` et `CA-6` ne peuvent pas diverger —
 * aucun export ne sort sans ligne au registre.
 *
 * **L'anonymisation répond à une demande de suppression**, et à elle seule :
 * c'est la réponse que le produit sait donner (`CA-3` — on remplace les
 * données identifiantes, on ne casse pas les agrégats). La proposer sur
 * n'importe quelle demande aurait fait d'un geste irréversible une case de
 * plus dans un formulaire.
 *
 * **L'aperçu précède la confirmation, et la confirmation est le matricule**
 * (`CA-4`) : une case « je confirme » se coche sans lire (`HRP-079`). Le
 * serveur l'exige de toute façon — l'écran ne peut donc pas tricher — et
 * c'est lui qui dit le refus quand le dossier est encore en poste (`CA-7`),
 * plutôt qu'une règle rejouée ici qui finirait par ne plus dire la même chose
 * (`HRP-070`).
 *
 * **Les deux gestes portent leur propre permission** et non celle de l'écran :
 * sortir le dossier d'une personne n'est pas relire un registre. Un bouton
 * absent faute de droit ne s'explique pas — dire qu'une porte existe quand on
 * ne peut pas l'ouvrir n'aide personne (`HRP-077`).
 */
export function OngletDemandes({ peutConfigurer }: { peutConfigurer: boolean }): React.JSX.Element {
  const t = useTranslations('confidentialite');
  const tErreurs = useTranslations('erreurs');
  const droits = usePermissions();
  const peutExporter = droits.has(PERMISSIONS.EMPLOYES_DONNEES_EXPORTER);
  const peutAnonymiser = droits.has(PERMISSIONS.EMPLOYES_DONNEES_ANONYMISER);

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);
  const demandes = useListe<DemandeAcces>('/confidentialite/demandes', version);
  // Partis compris : la demande vient souvent d'un ancien salarié.
  const employes = useListe<EmployeFiche>('/employes?inclurePartis=true', 0);
  const actions = useActions(recharger, t, tErreurs);

  const [saisie, setSaisie] = React.useState({
    employeId: '',
    type: 'ACCES' as TypeDemandeAcces,
    demandeur: '',
    recueLe: new Date().toISOString().slice(0, 10),
  });

  const [traitee, setTraitee] = React.useState<string | null>(null);
  const [statut, setStatut] = React.useState<StatutDemandeAcces>('EN_COURS');
  const [traitement, setTraitement] = React.useState('');

  const [anonymisee, setAnonymisee] = React.useState<string | null>(null);
  const [apercu, setApercu] = React.useState<ApercuAnonymisation | null>(null);
  const [erreurApercu, setErreurApercu] = React.useState<string | null>(null);
  const [confirmation, setConfirmation] = React.useState('');

  const ouvertes = demandes.items.filter((ligne) => !demandeClose(ligne.statut));

  async function enregistrer(): Promise<void> {
    const fait = await actions.agir(
      () => apiFetch('/confidentialite/demandes', { method: 'POST', body: saisie }),
      t('demandes.enregistree'),
    );
    if (fait) setSaisie({ ...saisie, employeId: '', demandeur: '' });
  }

  async function traiter(demande: DemandeAcces): Promise<void> {
    const fait = await actions.agir(
      () =>
        apiFetch(`/confidentialite/demandes/${demande.id}`, {
          method: 'PATCH',
          body: {
            statut,
            ...(traitement.trim() === '' ? {} : { traitement: traitement.trim() }),
          },
        }),
      t('demandes.traitee'),
    );
    if (fait) {
      setTraitee(null);
      setTraitement('');
    }
  }

  /** `CA-2` — produire puis récupérer : l'export est un fichier du stockage. */
  async function exporter(demande: DemandeAcces): Promise<void> {
    await actions.agir(async () => {
      const resume = await apiFetch<ResumeExportPersonnel>(
        `/confidentialite/demandes/${demande.id}/export`,
        { method: 'POST' },
      );
      const lien = await apiFetch<LienSigne>(`/fichiers/${resume.fichierId}/lien`, {
        method: 'POST',
      });
      await apiTelecharger(lien.url, resume.nomFichier);
    }, t('demandes.exportProduit'));
  }

  async function ouvrirLAnonymisation(demande: DemandeAcces): Promise<void> {
    setAnonymisee(demande.id);
    setApercu(null);
    setErreurApercu(null);
    setConfirmation('');
    actions.oublier();
    try {
      setApercu(
        await apiFetch<ApercuAnonymisation>(`/employes/${demande.employeId}/donnees/anonymisation`),
      );
    } catch (cause) {
      setErreurApercu(messageDErreur(cause, t, tErreurs));
    }
  }

  async function anonymiser(demande: DemandeAcces): Promise<void> {
    const fait = await actions.agir(
      () =>
        apiFetch(`/employes/${demande.employeId}/donnees/anonymisation`, {
          method: 'POST',
          body: { confirmation },
        }),
      t('demandes.anonymisee'),
    );
    if (fait) {
      setAnonymisee(null);
      setApercu(null);
      setConfirmation('');
    }
  }

  return (
    <div className="space-y-6">
      <BandeauActions erreur={actions.erreur} succes={actions.succes} />

      {peutConfigurer ? (
        <section
          aria-label={t('demandes.nouvelle.legende')}
          className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
        >
          <h2 className="font-medium">{t('demandes.nouvelle.titre')}</h2>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <label htmlFor="demande-employe" className="block text-sm font-medium">
                {t('demandes.nouvelle.employe')}
              </label>
              <Select
                id="demande-employe"
                value={saisie.employeId}
                onChange={(e) => {
                  const choisi = employes.items.find((ligne) => ligne.id === e.target.value);
                  // Le demandeur est le plus souvent l'intéressé : proposé, modifiable.
                  setSaisie({
                    ...saisie,
                    employeId: e.target.value,
                    demandeur: choisi ? `${choisi.prenom} ${choisi.nom}` : saisie.demandeur,
                  });
                }}
              >
                <option value="">{t('demandes.nouvelle.choisirEmploye')}</option>
                {employes.items.map((ligne) => (
                  <option key={ligne.id} value={ligne.id}>
                    {t('demandes.nouvelle.dossier', {
                      nom: `${ligne.prenom} ${ligne.nom}`,
                      matricule: ligne.matricule,
                    })}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1">
              <label htmlFor="demande-type" className="block text-sm font-medium">
                {t('demandes.nouvelle.type')}
              </label>
              <Select
                id="demande-type"
                value={saisie.type}
                onChange={(e) => setSaisie({ ...saisie, type: e.target.value as TypeDemandeAcces })}
              >
                {TYPES_DEMANDE_ACCES.map((type) => (
                  <option key={type} value={type}>
                    {t(`demandes.types.${type.toLowerCase()}`)}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1">
              <label htmlFor="demande-demandeur" className="block text-sm font-medium">
                {t('demandes.nouvelle.demandeur')}
              </label>
              <Input
                id="demande-demandeur"
                value={saisie.demandeur}
                onChange={(e) => setSaisie({ ...saisie, demandeur: e.target.value })}
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="demande-recue" className="block text-sm font-medium">
                {t('demandes.nouvelle.recueLe')}
              </label>
              <Input
                id="demande-recue"
                type="date"
                value={saisie.recueLe}
                onChange={(e) => setSaisie({ ...saisie, recueLe: e.target.value })}
              />
            </div>
          </div>

          <p className="text-muted-foreground text-xs">{t('demandes.nouvelle.aide')}</p>

          <Button type="button" disabled={actions.enCours} onClick={() => void enregistrer()}>
            {t('demandes.nouvelle.enregistrer')}
          </Button>
        </section>
      ) : null}

      <section aria-label={t('demandes.ouvertes.legende')} className="space-y-3">
        <h2 className="font-medium">{t('demandes.ouvertes.titre')}</h2>

        {ouvertes.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('demandes.ouvertes.aucune')}</p>
        ) : (
          <ul className="space-y-3">
            {ouvertes.map((demande) => (
              <li
                key={demande.id}
                className="border-border-soft bg-card shadow-card space-y-3 rounded-xl border p-4"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-medium">
                    {t('demandes.ligne.titre', {
                      type: t(`demandes.types.${demande.type.toLowerCase()}`),
                      nom: demande.employeNom ?? t('demandes.ligne.dossierAnonymise'),
                    })}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {demande.enRetard
                      ? t('demandes.ligne.enRetard', { jours: demande.delaiJours })
                      : t('demandes.ligne.delai', { jours: demande.delaiJours })}
                  </p>
                </div>

                <p className="text-muted-foreground text-sm">
                  {t('demandes.ligne.recue', {
                    demandeur: demande.demandeur,
                    date: dateFr(demande.recueLe),
                    statut: t(`demandes.statuts.${demande.statut.toLowerCase()}`),
                  })}
                </p>

                <div className="flex flex-wrap gap-2">
                  {peutConfigurer ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setTraitee(traitee === demande.id ? null : demande.id);
                        setStatut(demande.statut === 'RECUE' ? 'EN_COURS' : 'TRAITEE');
                        setTraitement(demande.traitement ?? '');
                        actions.oublier();
                      }}
                    >
                      {t('demandes.ligne.traiter')}
                    </Button>
                  ) : null}

                  {peutExporter ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={actions.enCours}
                      onClick={() => void exporter(demande)}
                    >
                      {t('demandes.ligne.exporter')}
                    </Button>
                  ) : null}

                  {peutAnonymiser && demande.type === 'SUPPRESSION' ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void ouvrirLAnonymisation(demande)}
                    >
                      {t('demandes.ligne.anonymiser')}
                    </Button>
                  ) : null}
                </div>

                {traitee === demande.id ? (
                  <div className="border-border space-y-3 border-t pt-3">
                    <div className="space-y-1">
                      <label htmlFor={`statut-${demande.id}`} className="block text-sm font-medium">
                        {t('demandes.traitement.statut')}
                      </label>
                      <Select
                        id={`statut-${demande.id}`}
                        className="w-auto"
                        value={statut}
                        onChange={(e) => setStatut(e.target.value as StatutDemandeAcces)}
                      >
                        {STATUTS_DEMANDE_ACCES.map((candidat) => (
                          <option key={candidat} value={candidat}>
                            {t(`demandes.statuts.${candidat.toLowerCase()}`)}
                          </option>
                        ))}
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={`traitement-${demande.id}`}
                        className="block text-sm font-medium"
                      >
                        {t('demandes.traitement.texte')}
                      </label>
                      <Textarea
                        id={`traitement-${demande.id}`}
                        rows={3}
                        value={traitement}
                        onChange={(e) => setTraitement(e.target.value)}
                        aria-describedby={`traitement-aide-${demande.id}`}
                      />
                      <p
                        id={`traitement-aide-${demande.id}`}
                        className="text-muted-foreground text-xs"
                      >
                        {traitementExige(statut)
                          ? t('demandes.traitement.exige')
                          : t('demandes.traitement.facultatif')}
                      </p>
                    </div>

                    <Button
                      type="button"
                      disabled={actions.enCours}
                      onClick={() => void traiter(demande)}
                    >
                      {t('demandes.traitement.enregistrer')}
                    </Button>
                  </div>
                ) : null}

                {anonymisee === demande.id && erreurApercu !== null ? (
                  <p role="alert" className="text-destructive text-sm">
                    {erreurApercu}
                  </p>
                ) : null}

                {anonymisee === demande.id && apercu !== null ? (
                  <div className="border-border space-y-3 border-t pt-3">
                    <p className="text-sm font-medium">{t('demandes.anonymisation.titre')}</p>

                    {apercu.refus === null ? null : (
                      <p role="alert" className="text-destructive text-sm">
                        {phraseDeRefusAnonymisation(apercu.refus, t)}
                      </p>
                    )}

                    <p className="text-sm">
                      {t('demandes.anonymisation.conserve', {
                        conges: apercu.conserve.demandesConge,
                        evaluations: apercu.conserve.evaluations,
                        historique: apercu.conserve.entreesHistorique,
                        audit: apercu.conserve.entreesAudit,
                      })}
                    </p>
                    <p className="text-sm">
                      {t('demandes.anonymisation.remplace', {
                        champs: apercu.champsRemplaces.length,
                      })}
                    </p>
                    <p role="note" className="text-sm font-medium">
                      {t('demandes.anonymisation.irreversible')}
                    </p>

                    {apercu.refus === null ? (
                      <div className="flex flex-wrap items-end gap-3">
                        <div className="space-y-1">
                          <label
                            htmlFor={`confirmation-${demande.id}`}
                            className="block text-sm font-medium"
                          >
                            {t('demandes.anonymisation.confirmation', {
                              matricule: apercu.matricule,
                            })}
                          </label>
                          <Input
                            id={`confirmation-${demande.id}`}
                            value={confirmation}
                            onChange={(e) => setConfirmation(e.target.value)}
                          />
                        </div>
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={actions.enCours || confirmation.trim() === ''}
                          onClick={() => void anonymiser(demande)}
                        >
                          {t('demandes.anonymisation.confirmer')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
