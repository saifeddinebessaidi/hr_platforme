'use client';

import type {
  ActionSuivie,
  Carte,
  CalendrierCarte,
  DocumentCarte,
  EquipeCarte,
  MonEspace,
  SoldeConge,
  DemandeFiche,
} from '@hrp/shared';
import {
  CalendarDays,
  FileText,
  IdCard,
  Send,
  Target,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { useRessource, type Traduire } from '@/components/common/ressources';
import { Avatar } from '@/components/common/avatar';
import { BadgeStatut } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { enJours } from '@/components/conges/commun';
import { dateFr, moisFr } from '@/lib/format';

/**
 * Mon espace — écran `EMP-ESP-001` (HRP-069, `CA-ESP-01`).
 *
 * L'écran d'accueil de la très grande majorité des utilisateurs, et la
 * principale promesse du produit côté employé : trouver ses réponses sans
 * solliciter les RH.
 *
 * Quatre décisions le structurent.
 *
 * **Un appel, pas six.** L'agrégat arrive d'un bloc : six requêtes auraient
 * fait un écran qui se construit par morceaux sous les yeux de l'utilisateur,
 * et `NFR-PER-01` ne laisse que deux secondes.
 *
 * **Chaque carte dit son état** (`CA-5` de la spécification) : une carte en
 * échec se signale à sa place et n'emporte pas l'écran. `Carte` distingue
 * l'échec du **vide**, parce que « rien à montrer » est une information et
 * pas une panne — les dire pareil ferait appeler les RH pour rien, ce que cet
 * écran existe précisément pour éviter.
 *
 * **Les actions viennent du serveur** (`CA-4`) : c'est lui qui dit si un
 * congé peut être déposé et pourquoi non. Une règle rejouée à l'écran aurait
 * été la première lue par l'utilisateur, et la seconde à décider.
 *
 * **Les cartes s'empilent** (`CA-6`) : une grille qui passe de trois colonnes
 * à une, sans largeur fixe nulle part — c'est ce qui évite le défilement
 * horizontal plutôt qu'un point de rupture de plus.
 */
export function MonEspaceEcran(): React.JSX.Element {
  const t = useTranslations('monEspace');
  const tErreurs = useTranslations('erreurs');
  const espace = useRessource<MonEspace>('/moi/espace', 0);

  if (espace.chargement) return <p role="status">{t('chargement')}</p>;

  if (!espace.valeur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {tErreurs(espace.erreur ?? 'INTERNAL_ERROR')}
      </p>
    );
  }

  const mien = espace.valeur;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t('titre', { prenom: mien.informations.prenom })}
          </h1>
          <p className="text-muted-foreground text-sm">
            {t('sousTitre', {
              poste: mien.informations.poste,
              departement: mien.informations.departement ?? t('sansDepartement'),
            })}
          </p>
        </div>

        {/* `CA-4` — l'action est ouverte ou fermée par le serveur, et quand
            elle est fermée elle dit pourquoi : un bouton grisé muet se lit
            comme une panne. */}
        {mien.actions.congePossible ? (
          <Button asChild>
            <Link href="/conges/nouvelle">{t('actions.demanderConge')}</Link>
          </Button>
        ) : (
          <p className="text-muted-foreground max-w-xs text-sm">
            {t(`actions.fermee.${(mien.actions.raison ?? 'SANS_DROIT').toLowerCase()}`)}
          </p>
        )}
      </header>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <CarteInformations espace={mien} />
        <CarteEquipe carte={mien.equipe} />
        <CarteSoldes carte={mien.soldes} ouvert={mien.actions.congePossible} />
        <CarteDemandes carte={mien.demandes} />
        <CarteCalendrier carte={mien.calendrier} />
        <CarteDocuments carte={mien.documents} />
        <CarteDeveloppement carte={mien.developpement} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// L'enveloppe d'une carte
// ---------------------------------------------------------------------------

/**
 * Le cadre commun : titre, lien, et les trois états.
 *
 * Écrit une fois : six cartes qui gèrent chacune leur « chargement, vide,
 * erreur » auraient fini par ne pas les dire pareil, et c'est l'écran qui
 * aurait eu l'air incohérent.
 */
function Cadre({
  titre,
  icone: Icone,
  lien,
  libelleLien,
  children,
}: {
  titre: string;
  icone: LucideIcon;
  lien?: string;
  libelleLien?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const identifiant = `carte-${titre.replace(/\s+/g, '-').toLowerCase()}`;

  return (
    <section
      aria-labelledby={identifiant}
      className="border-border-soft bg-card shadow-card flex flex-col gap-4 rounded-xl border p-5"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="bg-primary-surface text-primary-on-surface flex size-9 shrink-0 items-center justify-center rounded-lg"
        >
          <Icone className="size-4" />
        </span>
        <h2 id={identifiant} className="flex-1 font-semibold">
          {titre}
        </h2>
        {lien && libelleLien ? (
          <Link className="text-primary text-sm font-medium hover:underline" href={lien}>
            {libelleLien}
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** Le message d'une carte qui a échoué — distinct de « rien à montrer ». */
function EnEchec({ t }: { t: Traduire }): React.JSX.Element {
  return (
    <p role="alert" className="text-destructive text-sm">
      {t('carteEnEchec')}
    </p>
  );
}

/** Le message d'une carte vide. Une information, pas une panne. */
function Vide({ texte }: { texte: string }): React.JSX.Element {
  return <p className="text-muted-foreground text-sm">{texte}</p>;
}

// ---------------------------------------------------------------------------
// Les cartes
// ---------------------------------------------------------------------------

function CarteInformations({ espace }: { espace: MonEspace }): React.JSX.Element {
  const t = useTranslations('monEspace');
  const informations = espace.informations;

  return (
    <Cadre
      icone={IdCard}
      titre={t('cartes.informations')}
      lien="/moi/informations"
      libelleLien={t('voirTout')}
    >
      <dl className="grid gap-2 text-sm">
        <Ligne libelle={t('champs.matricule')} valeur={informations.matricule} />
        <Ligne libelle={t('champs.poste')} valeur={informations.poste} />
        <Ligne libelle={t('champs.emailPro')} valeur={informations.emailPro} />
        <Ligne libelle={t('champs.site')} valeur={informations.site ?? t('sansSite')} />
        <Ligne libelle={t('champs.dateEmbauche')} valeur={dateFr(informations.dateEmbauche)} />
      </dl>
    </Cadre>
  );
}

/** Au-delà, la carte renvoie à l'écran « Mon équipe ». */
const COLLEGUES_AFFICHES = 4;

function Personne({ nom, detail }: { nom: string; detail: string }): React.JSX.Element {
  return (
    <li className="flex items-center gap-3">
      <Avatar nom={nom} />
      <span className="min-w-0">
        <span className="block truncate font-medium">{nom}</span>
        <span className="text-muted-foreground block truncate text-xs">{detail}</span>
      </span>
    </li>
  );
}

function CarteEquipe({ carte }: { carte: Carte<EquipeCarte> }): React.JSX.Element {
  const t = useTranslations('monEspace');

  return (
    <Cadre icone={Users} titre={t('cartes.equipe')} lien="/moi/equipe" libelleLien={t('voirTout')}>
      {carte.etat === 'erreur' ? (
        <EnEchec t={t} />
      ) : carte.valeur.manager === null ? (
        /* `CA-2` — sans manager, le département plutôt qu'une carte muette. */
        <Vide
          texte={t('equipeSansManager', {
            departement: carte.valeur.departement ?? t('sansDepartement'),
          })}
        />
      ) : (
        <ul className="space-y-3 text-sm">
          <Personne
            nom={carte.valeur.manager.nom}
            detail={t('equipeManager', { poste: carte.valeur.manager.poste })}
          />
          {carte.valeur.collegues.slice(0, COLLEGUES_AFFICHES).map((collegue) => (
            <Personne key={collegue.employeId} nom={collegue.nom} detail={collegue.poste} />
          ))}
          {carte.valeur.collegues.length > COLLEGUES_AFFICHES ? (
            <li className="text-muted-foreground text-xs">
              {t('equipeAutres', { nombre: carte.valeur.collegues.length - COLLEGUES_AFFICHES })}
            </li>
          ) : null}
        </ul>
      )}
    </Cadre>
  );
}

function CarteSoldes({
  carte,
  ouvert,
}: {
  carte: Carte<readonly SoldeConge[]>;
  ouvert: boolean;
}): React.JSX.Element {
  const t = useTranslations('monEspace');

  return (
    <Cadre
      icone={Wallet}
      titre={t('cartes.soldes')}
      {...(ouvert ? { lien: '/conges', libelleLien: t('voirTout') } : {})}
    >
      {carte.etat === 'erreur' ? (
        <EnEchec t={t} />
      ) : carte.valeur.length === 0 ? (
        <Vide texte={t('soldesVides')} />
      ) : (
        <dl className="grid grid-cols-2 gap-3">
          {carte.valeur.map((solde) => (
            <div key={solde.typeCongeId} className="bg-muted/60 rounded-lg p-3">
              <dt className="text-muted-foreground text-xs">{solde.typeCongeLibelle}</dt>
              <dd className="text-2xl font-semibold tabular-nums">
                {t('jours', { jours: enJours(solde.disponibleDemiJournees) })}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Cadre>
  );
}

function CarteDemandes({ carte }: { carte: Carte<readonly DemandeFiche[]> }): React.JSX.Element {
  const t = useTranslations('monEspace');
  const tConges = useTranslations('conges');

  return (
    <Cadre icone={Send} titre={t('cartes.demandes')} lien="/conges" libelleLien={t('voirTout')}>
      {carte.etat === 'erreur' ? (
        <EnEchec t={t} />
      ) : carte.valeur.length === 0 ? (
        <Vide texte={t('demandesVides')} />
      ) : (
        <ul className="space-y-3 text-sm">
          {carte.valeur.map((demande) => (
            <li key={demande.id} className="flex items-start justify-between gap-3">
              <span>
                <Link className="font-medium hover:underline" href={`/conges/${demande.id}`}>
                  {tConges('mesDemandes.periode', {
                    debut: dateFr(demande.debut),
                    fin: dateFr(demande.fin),
                  })}
                </Link>
                <span className="text-muted-foreground block text-xs">
                  {t('demandeDeposee', { le: dateFr(demande.soumiseLe) })}
                </span>
              </span>
              {/* `CA-3` — statut **et** date de soumission. */}
              <BadgeStatut statut={demande.statut}>
                {tConges(`mesDemandes.statuts.${demande.statut.toLowerCase()}`)}
              </BadgeStatut>
            </li>
          ))}
        </ul>
      )}
    </Cadre>
  );
}

function CarteCalendrier({ carte }: { carte: Carte<CalendrierCarte> }): React.JSX.Element {
  const t = useTranslations('monEspace');

  if (carte.etat === 'erreur') {
    return (
      <Cadre
        icone={CalendarDays}
        titre={t('cartes.calendrier')}
        lien="/moi/calendrier"
        libelleLien={t('voirTout')}
      >
        <EnEchec t={t} />
      </Cadre>
    );
  }

  const vide = carte.valeur.absences.length === 0 && carte.valeur.joursFeries.length === 0;

  return (
    <Cadre
      icone={CalendarDays}
      titre={t('cartes.calendrier')}
      lien="/moi/calendrier"
      libelleLien={t('voirTout')}
    >
      <p className="text-muted-foreground text-xs">{moisFr(carte.valeur.mois)}</p>
      {vide ? (
        <Vide texte={t('calendrierVide')} />
      ) : (
        <ul className="space-y-3 text-sm">
          {carte.valeur.absences.map((absence) => (
            <li key={absence.demandeId} className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: absence.typeCouleur }}
              />
              {/* Le type est **écrit** : rien ne tient à la seule couleur. */}
              {t('calendrierAbsence', {
                type: absence.typeLibelle,
                debut: dateFr(absence.debut),
                fin: dateFr(absence.fin),
              })}
            </li>
          ))}
          {carte.valeur.joursFeries.map((ferie) => (
            <li key={ferie.date} className="text-muted-foreground">
              {t('calendrierFerie', { libelle: ferie.libelle, date: dateFr(ferie.date) })}
            </li>
          ))}
        </ul>
      )}
    </Cadre>
  );
}

function CarteDocuments({ carte }: { carte: Carte<readonly DocumentCarte[]> }): React.JSX.Element {
  const t = useTranslations('monEspace');

  return (
    <Cadre
      icone={FileText}
      titre={t('cartes.documents')}
      lien="/moi/documents"
      libelleLien={t('voirTout')}
    >
      {carte.etat === 'erreur' ? (
        <EnEchec t={t} />
      ) : carte.valeur.length === 0 ? (
        <Vide texte={t('documentsVides')} />
      ) : (
        <ul className="space-y-3 text-sm">
          {carte.valeur.map((document) => (
            <li key={document.id}>
              {document.titre}
              {document.joursAvantExpiration !== null && document.joursAvantExpiration <= 60 ? (
                <span className="text-destructive ml-2 text-xs">
                  {t('documentExpire', { jours: document.joursAvantExpiration })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Cadre>
  );
}

/**
 * `HRP-091`, `CA-4` — les actions convenues dont je réponds.
 *
 * **Le retard est dit par un mot** et non par une couleur seule
 * (`HRP-081`, `HRP-054`), et le serveur l'a déjà calculé : le rejouer ici
 * ferait de l'horloge du poste la seconde vérité (`HRP-046`).
 *
 * **Pas de lien « voir tout »** : il n'existe pas d'écran du plan de
 * développement — chaque action se relit sur l'entretien qui l'a convenue,
 * et c'est là que mène sa campagne (`HRP-126` ouvrira le suivi).
 */
function CarteDeveloppement({
  carte,
}: {
  carte: Carte<readonly ActionSuivie[]>;
}): React.JSX.Element {
  const t = useTranslations('monEspace');

  return (
    <Cadre icone={Target} titre={t('cartes.developpement')}>
      {carte.etat === 'erreur' ? (
        <EnEchec t={t} />
      ) : carte.valeur.length === 0 ? (
        <Vide texte={t('developpementVide')} />
      ) : (
        <ul className="space-y-3 text-sm">
          {carte.valeur.map((action) => (
            <li key={action.id}>
              {action.libelle}
              <span className="text-muted-foreground ml-2 text-xs">
                {t('developpementEcheance', { date: dateFr(action.echeance) })}
              </span>
              {action.enRetard ? (
                <span className="text-destructive ml-2 text-xs font-semibold">
                  {t('developpementEnRetard')}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Cadre>
  );
}

function Ligne({ libelle, valeur }: { libelle: string; valeur: string }): React.JSX.Element {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{libelle}</dt>
      <dd className="text-right">{valeur}</dd>
    </div>
  );
}
