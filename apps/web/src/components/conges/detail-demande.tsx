'use client';

import {
  MOTIF_DECISION_MIN,
  REFUS_DECISION,
  type DemandeDetail,
  type DemandeFiche,
  type LienSigne,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useRessource, type Traduire } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, RESEAU, apiFetch } from '@/lib/api';
import { dateFr } from '@/lib/format';
import { BadgeStatut } from '@/components/ui/badge';
import { enJours, enQuantite, heureDuJour } from './commun';

/**
 * Écran `LEA-REQ-002` — détail et validation d'une demande (HRP-062).
 *
 * **Le contexte vient du serveur, en une réponse.** Solde du demandeur,
 * absences déjà validées dans l'équipe, historique de ses demandes : c'est ce
 * qui fait la valeur de l'écran, et le charger en quatre appels aurait permis
 * d'afficher la demande sans — c'est-à-dire de décider à l'aveugle au premier
 * réseau lent.
 *
 * **Le motif de refus est exigé ici *et* au serveur.** Ici pour que le bouton
 * dise pourquoi il est fermé plutôt que de rendre un 422 ; au serveur parce
 * que l'écran n'est pas le seul chemin d'écriture (`EXI-CON-04`).
 *
 * **Un champ fermé est `null`, pas vide.** `soldeLisible` dit si l'appelant a
 * le droit de voir le solde ; un zéro affiché à sa place se lirait « cette
 * personne n'a plus rien », ce qui est une information, et fausse.
 */

type Geste = 'valider' | 'refuser' | 'annuler';

export function DetailDemande({ id }: { id: string }): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const [version, setVersion] = React.useState(0);
  const demande = useRessource<DemandeDetail>(`/conges/demandes/${id}`, version);
  const [geste, setGeste] = React.useState<Geste | null>(null);
  const [motif, setMotif] = React.useState('');
  const [bandeau, setBandeau] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const detail = demande.valeur;

  if (demande.chargement) return <p role="status">{t('detail.chargement')}</p>;
  if (!detail) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {tErreurs(demande.erreur ?? 'NOT_FOUND')}
      </p>
    );
  }

  /*
   * Le motif est obligatoire au refus toujours, à l'annulation seulement
   * quand on défait la demande d'un autre (`HRP-064`, `CA-6`). La règle
   * n'est **pas réécrite ici** : le serveur l'a tranchée et la rend dans
   * `annulation.motifObligatoire`, parce qu'elle dépend de qui regarde —
   * ce que l'écran ne sait pas.
   */
  const motifExige =
    geste === 'refuser' || (geste === 'annuler' && detail.annulation.motifObligatoire);

  /*
   * **Retirer** une demande en attente et **annuler** une absence accordée
   * sont la même écriture et deux mots différents : le premier défait une
   * intention, le second une absence que l'équipe a déjà prise en compte.
   * Les confondre à l'écran ferait hésiter sur un geste qui n'a rien
   * d'engageant.
   */
  const retrait = detail.statut === 'EN_ATTENTE';
  const motifPret = !motifExige || motif.trim().length >= MOTIF_DECISION_MIN;

  async function decider(): Promise<void> {
    if (geste === null) return;
    setEnCours(true);
    setBandeau(null);

    try {
      await apiFetch<DemandeFiche>(`/conges/demandes/${id}/${geste}`, {
        method: 'POST',
        body: motifExige ? { motif: motif.trim() } : { motif: null },
      });
      setGeste(null);
      setMotif('');
      setVersion((precedent) => precedent + 1);
    } catch (cause) {
      setBandeau(phraseDeRefusDecision(cause, t, tErreurs));
      // On recharge quand même : si un autre valideur est passé, l'écran doit
      // montrer la décision prise plutôt que de garder un formulaire ouvert
      // sur une demande qui n'attend plus rien.
      setVersion((precedent) => precedent + 1);
    } finally {
      setEnCours(false);
    }
  }

  async function ouvrirLeJustificatif(fichierId: string): Promise<void> {
    setBandeau(null);
    try {
      // `CA-6` — le lien est **émis**, signé, et l'émission est consignée :
      // c'est l'émission qui vaut consultation (`HRP-045`).
      const lien = await apiFetch<LienSigne>(`/fichiers/${fichierId}/lien`, { method: 'POST' });
      window.open(lien.url, '_blank', 'noopener');
    } catch (cause) {
      setBandeau(phraseDeRefusDecision(cause, t, tErreurs));
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('detail.titre', { nom: detail.demandeur.nom })}
        </h1>
        <p className="text-muted-foreground text-sm">
          {t('detail.sousTitre', {
            poste: detail.demandeur.poste,
            departement: detail.demandeur.departement ?? t('detail.sansDepartement'),
          })}
        </p>
      </header>

      {bandeau ? (
        <p
          role="alert"
          className="border-destructive text-destructive rounded-md border p-3 text-sm"
        >
          {bandeau}
        </p>
      ) : null}

      <section
        aria-labelledby="demande-titre"
        className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
      >
        <h2 id="demande-titre" className="text-sm font-semibold">
          {t('detail.sections.demande')}
        </h2>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <Ligne libelle={t('detail.champs.type')} valeur={detail.typeLibelle} />
          <Ligne
            libelle={t('detail.champs.periode')}
            valeur={t('mesDemandes.periode', {
              debut: dateFr(detail.debut),
              fin: dateFr(detail.fin),
            })}
          />
          <Ligne libelle={t('detail.champs.jours')} valeur={enQuantite(detail)} />
          {detail.titre ? <Ligne libelle={t('detail.champs.titre')} valeur={detail.titre} /> : null}
          {detail.heureDebutMinutes !== null && detail.dureeMinutes !== null ? (
            <Ligne
              libelle={t('detail.champs.horaire')}
              valeur={t('detail.horaire', {
                debut: heureDuJour(detail.heureDebutMinutes),
                fin: heureDuJour(detail.heureDebutMinutes + detail.dureeMinutes),
              })}
            />
          ) : null}
          <Ligne
            libelle={t('detail.champs.statut')}
            valeur={t(`mesDemandes.statuts.${detail.statut.toLowerCase()}`)}
          />
          {detail.motif ? <Ligne libelle={t('detail.champs.motif')} valeur={detail.motif} /> : null}
          {detail.motifDerogation ? (
            <Ligne libelle={t('detail.champs.derogation')} valeur={detail.motifDerogation} />
          ) : null}
          {/* `RG-CON-04` — « confiée aux RH » n'est pas « sans valideur » :
              la distinction se lit, sinon la demande a l'air oubliée. */}
          <Ligne
            libelle={t('detail.champs.valideur')}
            valeur={t(`detail.valideurs.${detail.valideurSource.toLowerCase()}`)}
          />
        </dl>

        {detail.justificatifId ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void ouvrirLeJustificatif(detail.justificatifId ?? '')}
          >
            {t('detail.actions.justificatif')}
          </Button>
        ) : null}
      </section>

      <section
        aria-labelledby="solde-titre"
        className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
      >
        <h2 id="solde-titre" className="text-sm font-semibold">
          {t('detail.sections.solde')}
        </h2>
        {!detail.decompteDuSolde ? (
          <p className="text-muted-foreground text-sm">{t('demande.apercu.sansSolde')}</p>
        ) : detail.soldeLisible ? (
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <Ligne
              libelle={t('detail.soldeAvant')}
              valeur={t('detail.jours', { jours: enJours(detail.soldeDemiJournees ?? 0) })}
            />
            <Ligne
              libelle={t('demande.apercu.soldeApres')}
              valeur={t('detail.jours', { jours: enJours(detail.soldeApresDemiJournees ?? 0) })}
            />
          </dl>
        ) : (
          // Fermé, et dit comme tel : une case vide se lirait « zéro ».
          <p className="text-muted-foreground text-sm">{t('detail.soldeFerme')}</p>
        )}
      </section>

      <section
        aria-labelledby="equipe-titre"
        className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4"
      >
        <h2 id="equipe-titre" className="text-sm font-semibold">
          {t('demande.apercu.equipe')}
        </h2>
        {detail.absencesEquipe.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('detail.equipeVide')}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {detail.absencesEquipe.map((absence) => (
              <li key={`${absence.nom}-${absence.debut}`}>
                {/* `RG-CON-05` : un nom et deux dates, jamais le type. */}
                {t('demande.apercu.absent', {
                  nom: absence.nom,
                  debut: dateFr(absence.debut),
                  fin: dateFr(absence.fin),
                })}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="historique-titre" className="space-y-2">
        <h2 id="historique-titre" className="text-sm font-semibold">
          {t('detail.sections.historique')}
        </h2>
        {detail.historique.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('detail.historiqueVide')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('mesDemandes.colonnes.type')}</TableHead>
                <TableHead>{t('mesDemandes.colonnes.periode')}</TableHead>
                <TableHead>{t('mesDemandes.colonnes.jours')}</TableHead>
                <TableHead>{t('mesDemandes.colonnes.statut')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.historique.map((ligne) => (
                <TableRow key={ligne.id}>
                  <TableCell>{ligne.typeLibelle}</TableCell>
                  <TableCell>
                    {t('mesDemandes.periode', {
                      debut: dateFr(ligne.debut),
                      fin: dateFr(ligne.fin),
                    })}
                  </TableCell>
                  <TableCell>{enQuantite(ligne)}</TableCell>
                  <TableCell>
                    <BadgeStatut statut={ligne.statut}>
                      {t(`mesDemandes.statuts.${ligne.statut.toLowerCase()}`)}
                    </BadgeStatut>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {detail.decision ? (
        <p
          role="status"
          className="border-border-soft bg-card shadow-card rounded-xl border p-4 text-sm"
        >
          {t('detail.decidee', {
            statut: t(`mesDemandes.statuts.${detail.decision.statut.toLowerCase()}`),
            par: detail.decision.parNom ?? t('detail.decideurInconnu'),
            le: dateFr(detail.decision.le),
          })}
          {detail.decision.motif ? ` — ${detail.decision.motif}` : ''}
        </p>
      ) : null}

      {detail.peutDecider ? (
        <section aria-labelledby="decision-titre" className="space-y-3">
          <h2 id="decision-titre" className="text-sm font-semibold">
            {t('detail.sections.decision')}
          </h2>
          {/* HRP-127, `CA-3` — la délégation est dite avant le geste, pour ne
              pas se découvrir dans l'audit. */}
          {detail.agissantPour ? (
            <p role="status" className="bg-muted rounded-md p-3 text-sm">
              {t('detail.agissantPour', { nom: detail.agissantPour.nom })}
            </p>
          ) : null}

          {geste === null ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => setGeste('valider')}>
                {t('detail.actions.valider')}
              </Button>
              <Button type="button" variant="outline" onClick={() => setGeste('refuser')}>
                {t('detail.actions.refuser')}
              </Button>
            </div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(evenement) => {
                evenement.preventDefault();
                void decider();
              }}
            >
              {motifExige ? (
                <FormField
                  id="decision-motif"
                  label={t('detail.champs.motifDecision')}
                  hint={t('detail.aideMotif')}
                  required
                >
                  <Textarea
                    id="decision-motif"
                    rows={3}
                    value={motif}
                    onChange={(evenement) => setMotif(evenement.target.value)}
                  />
                </FormField>
              ) : (
                <p className="text-muted-foreground text-sm">
                  {t(
                    detail.decompteDuSolde
                      ? 'detail.confirmerValidation'
                      : 'detail.confirmerValidationHorsSolde',
                  )}
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={!motifPret || enCours}>
                  {t(`detail.actions.confirmer.${geste}`)}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setGeste(null);
                    setMotif('');
                  }}
                >
                  {t('demande.actions.annuler')}
                </Button>
              </div>
            </form>
          )}
        </section>
      ) : null}

      {/* L'annulation est un geste à part : elle ne partage pas le bloc de
          décision, qui ne s'affiche que tant que la demande attend. La
          section apparaît aussi quand elle est **fermée** (`CA-3`) — « cette
          absence a commencé, voyez les RH » est une réponse, un bouton
          absent n'en est pas une. Fermée faute de droit, en revanche, elle
          n'apparaît pas du tout : `refus` vaut alors `null`. */}
      {detail.annulation.autorise || detail.annulation.refus !== null ? (
        <section aria-labelledby="annulation-titre" className="space-y-3">
          <h2 id="annulation-titre" className="text-sm font-semibold">
            {t(retrait ? 'detail.sections.retrait' : 'detail.sections.annulation')}
          </h2>

          {!detail.annulation.autorise ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t('detail.erreurs.annulationReserveeRh')}
            </p>
          ) : geste === 'annuler' ? (
            <form
              className="space-y-3"
              onSubmit={(evenement) => {
                evenement.preventDefault();
                void decider();
              }}
            >
              {/* Rien ne s'annule sans que les jours rendus soient annoncés —
                  au prorata, « 3 jours sur 5 » est exactement ce qu'on veut
                  savoir avant de confirmer (`CA-6`). */}
              <p className="text-sm">
                {t(
                  detail.annulation.prorata
                    ? 'detail.annulation.prorata'
                    : 'detail.annulation.restitution',
                  { jours: enJours(detail.annulation.restitutionDemiJournees) },
                )}
              </p>

              {motifExige ? (
                <FormField
                  id="annulation-motif"
                  label={t('detail.champs.motifDecision')}
                  hint={t('detail.aideMotif')}
                  required
                >
                  <Textarea
                    id="annulation-motif"
                    rows={3}
                    value={motif}
                    onChange={(evenement) => setMotif(evenement.target.value)}
                  />
                </FormField>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={!motifPret || enCours}>
                  {t(
                    retrait
                      ? 'detail.actions.confirmer.retrait'
                      : 'detail.actions.confirmer.annuler',
                  )}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setGeste(null);
                    setMotif('');
                  }}
                >
                  {t('demande.actions.annuler')}
                </Button>
              </div>
            </form>
          ) : (
            <Button type="button" variant="outline" onClick={() => setGeste('annuler')}>
              {t(retrait ? 'detail.actions.retrait' : 'detail.actions.annuler')}
            </Button>
          )}
        </section>
      ) : null}
    </div>
  );
}

function Ligne({ libelle, valeur }: { libelle: string; valeur: string }): React.JSX.Element {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{libelle}</dt>
      <dd>{valeur}</dd>
    </div>
  );
}

/**
 * Un refus de décision en phrase française.
 *
 * Par le **code** et ses paramètres (`details[].rule`) : « conflit » laisserait
 * croire à une panne, et le valideur recommencerait la même manœuvre. `CA-4`
 * veut un nom et une date, et ils sont dans les paramètres.
 */
export function phraseDeRefusDecision(cause: unknown, t: Traduire, tErreurs: Traduire): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const regle = cause.details?.[0]?.rule;
  const params = cause.details?.[0]?.params ?? {};

  if (regle === REFUS_DECISION.DEJA_TRAITEE) {
    return t('detail.erreurs.dejaTraitee', {
      par: String(params['par'] ?? t('detail.decideurInconnu')),
      le: dateFr(String(params['le'] ?? '')),
    });
  }
  if (regle === REFUS_DECISION.MOTIF_REQUIS) return t('detail.erreurs.motifRequis');
  if (regle === REFUS_DECISION.ANNULATION_RESERVEE_RH)
    return t('detail.erreurs.annulationReserveeRh');

  if (cause.code === 'VALIDATION_FAILED') return t('detail.erreurs.motifRequis');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}
