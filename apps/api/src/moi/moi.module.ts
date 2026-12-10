import { Module } from '@nestjs/common';
import { CongesModule } from '../conges/conges.module';
import { DocumentsModule } from '../documents/documents.module';
import { EmployesModule } from '../employes/employes.module';
import { OrganisationModule } from '../organisation/organisation.module';
import { PerformanceModule } from '../performance/performance.module';
import { PostesModule } from '../postes/postes.module';
import { ContexteController } from './contexte.controller';
import { ContexteService } from './contexte.service';
import { MonCalendrierController } from './calendrier.controller';
import { MonCalendrierService } from './calendrier.service';
import { MesEvaluationsController } from './evaluations.controller';
import { MonHistoriquePerformanceController } from './historique.controller';
import { MonEquipeController } from './equipe.controller';
import { MonEquipeService } from './equipe.service';
import { MesInformationsController, MonSalaireController } from './informations.controller';
import { MesInformationsService } from './informations.service';
import { MonEspaceController } from './mon-espace.controller';
import { MonEspaceService } from './mon-espace.service';
import { MesCandidaturesController, MesPostesController } from './postes.controller';

/**
 * Mon espace (HRP-031, puis `HRP-068` et suivants).
 *
 * Tout ce qui vit sous `/moi/` porte la même règle : l'acteur est celui de la
 * session, et **aucun endpoint n'accepte d'identifiant d'utilisateur**. Le
 * module existe dès maintenant pour que cette règle ait un endroit où être
 * écrite, plutôt que d'être redécouverte ticket par ticket.
 */
@Module({
  // `PrismaModule` est global : le réimporter n'ajouterait qu'une ligne.
  // L'agrégat de `HRP-069` **compose des services existants** : soldes et
  // demandes viennent des congés, les documents du leur. Les réécrire ici
  // aurait fait deux vérités sur le même chiffre.
  //
  // `EmployesModule` et `OrganisationModule` arrivent avec `HRP-070` : la
  // modification de son propre dossier passe par **le** service des dossiers
  // et par **la** configuration des champs, jamais par une copie — un second
  // chemin d'écriture aurait fini par ne pas tenir l'historique
  // professionnel ni auditer de la même façon.
  imports: [
    CongesModule,
    DocumentsModule,
    EmployesModule,
    OrganisationModule,
    PerformanceModule,
    // `HRP-112` — la candidature interne passe par **le** service des postes,
    // qui porte déjà le moteur de correspondance : un second aurait fini par
    // ne pas rendre le même score à l'employé et au recruteur.
    PostesModule,
  ],
  controllers: [
    ContexteController,
    MonEspaceController,
    MesInformationsController,
    MonSalaireController,
    MonEquipeController,
    MonCalendrierController,
    MesEvaluationsController,
    MonHistoriquePerformanceController,
    MesPostesController,
    MesCandidaturesController,
  ],
  providers: [
    ContexteService,
    MonEspaceService,
    MesInformationsService,
    MonEquipeService,
    MonCalendrierService,
  ],
})
export class MoiModule {}
