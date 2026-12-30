import { Injectable } from '@nestjs/common';
import {
  STATUT_TERMINAL,
  apercuExport,
  estPageUnique,
  selectionnerExport,
  type ApercuExportOrganigramme,
  type ExportOrganigrammeQuery,
  type NoeudExportOrganigramme,
} from '@hrp/shared';
import { ApiException } from '../../common/errors/api-exception';
import { requireTenantId } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { planifier, rendrePdf, rendreSvg, type Entete } from './rendu';

export interface FichierExportOrganigramme {
  contenu: Buffer;
  type: string;
  nomFichier: string;
  apercu: ApercuExportOrganigramme;
}

/**
 * Export de l'organigramme en PDF ou en image (`HRP-128`).
 *
 * **`CA-5` et `CA-8` n'ont pas une ligne de code à eux** : la population est
 * lue par le client Prisma **sous la portée** de la permission que la route
 * déclare, `organisation.organigramme.exporter` (`HRP-017`). C'est l'écart
 * délibéré avec la vue (`HRP-049`, `HRP-050`), qui **lève** la portée parce
 * qu'une projection minimale à l'écran le permet : un fichier, lui, sort de
 * la plateforme, se transfère et se garde (`HRP-042`). Les rôles système
 * portent ce droit en portée entreprise, et c'est donc toute l'entreprise
 * qui s'exporte ; un rôle personnalisé qui l'accorde en portée d'équipe
 * (`HRP-098`) exporte son équipe et rien d'autre, sans qu'aucun `if` l'ait
 * reconnu. Les partis sont écartés par le même `where` que la vue.
 *
 * **Pas de tâche de fond ni de lien signé** (écart assumé avec la
 * spécification) : le fichier se compose en mémoire en quelques
 * millisecondes pour deux mille personnes, et une file d'attente aurait
 * ajouté un état, un second chemin d'échec et une durée de vie de lien à
 * régler pour un geste qu'on attend devant l'écran (`HRP-101`, même refus
 * du mécanisme sans besoin).
 */
@Injectable()
export class OrganigrammeExportService {
  constructor(private readonly prisma: PrismaService) {}

  async apercu(query: ExportOrganigrammeQuery): Promise<ApercuExportOrganigramme> {
    const noeuds = await this.selection(query);
    return apercuExport(noeuds.length, query.format, query.miseEnPage);
  }

  async produire(
    query: ExportOrganigrammeQuery,
    maintenant = new Date(),
  ): Promise<FichierExportOrganigramme> {
    const noeuds = await this.selection(query);
    const apercu = apercuExport(noeuds.length, query.format, query.miseEnPage);
    const entreprise = await this.prisma.db.tenant.findFirstOrThrow({
      // `Tenant` n'est pas filtré par l'extension d'isolation : sans ce critère,
      // c'est la première entreprise de la base qui répond.
      where: { id: requireTenantId() },
      select: { name: true, defaultTimeZone: true },
    });

    // `CA-1` — la date d'export, à l'heure de l'entreprise et non du serveur.
    const date = new Intl.DateTimeFormat('fr-FR', {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZone: entreprise.defaultTimeZone,
    }).format(maintenant);
    const entete = enteteDe(entreprise.name, date, query, noeuds);
    const plan = planifier(noeuds, estPageUnique(query.format, query.miseEnPage));
    const jour = maintenant.toISOString().slice(0, 10);

    return query.format === 'PDF'
      ? {
          contenu: rendrePdf(plan, entete, maintenant),
          type: 'application/pdf',
          nomFichier: `organigramme-${jour}.pdf`,
          apercu,
        }
      : {
          contenu: rendreSvg(plan, entete),
          type: 'image/svg+xml; charset=utf-8',
          nomFichier: `organigramme-${jour}.svg`,
          apercu,
        };
  }

  private async selection(query: ExportOrganigrammeQuery): Promise<NoeudExportOrganigramme[]> {
    const lignes = await this.prisma.db.employee.findMany({
      where: { status: { not: STATUT_TERMINAL } },
      select: {
        id: true,
        managerId: true,
        firstName: true,
        lastName: true,
        jobTitle: true,
        department: { select: { name: true } },
      },
    });
    const noeuds = selectionnerExport(
      lignes.map((ligne) => ({
        id: ligne.id,
        managerId: ligne.managerId,
        nom: `${ligne.firstName} ${ligne.lastName}`,
        poste: ligne.jobTitle,
        departement: ligne.department?.name ?? null,
      })),
      { racine: query.racine, profondeur: query.profondeur },
    );
    // Hors périmètre ou inexistante : la même réponse (`HRP-011`, `HRP-017`).
    if (noeuds === null) throw ApiException.notFound('employe');
    return noeuds;
  }
}

/**
 * Les textes du document. Ils vivent ici et non dans les messages de
 * l'interface : c'est un fichier que le serveur compose, comme les en-têtes
 * du CSV de l'annuaire (`HRP-042`).
 */
function enteteDe(
  entreprise: string,
  date: string,
  query: ExportOrganigrammeQuery,
  noeuds: readonly NoeudExportOrganigramme[],
): Entete {
  const perimetre =
    query.racine !== undefined ? `Branche de ${noeuds[0]?.nom ?? '—'}` : 'Organigramme complet';
  const profondeur =
    query.profondeur !== undefined
      ? ` · ${query.profondeur} niveau${query.profondeur > 1 ? 'x' : ''}`
      : '';
  const personnes = `${noeuds.length} personne${noeuds.length > 1 ? 's' : ''}`;
  return {
    titre: `Organigramme — ${entreprise}`,
    sousTitre: `${perimetre}${profondeur} · ${personnes} · exporté le ${date}`,
    mentionPied: 'Document interne — contient des données personnelles',
    pagination: (page, total) => `Page ${page} / ${total}`,
    boucle: 'Boucle hiérarchique',
  };
}
