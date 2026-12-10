import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import {
  ETAPES_ASSISTANT_IDS,
  modifierProfilSchema,
  type ModifierProfilInput,
  type ProfilEntreprise,
  PERMISSION_ASSISTANT,
  STATUTS_ETAPE,
  type EtapeAssistant,
  type EtatAssistant,
  type StatutEtape,
} from '@hrp/shared';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { AssistantService } from './assistant.service';

/**
 * Assistant de mise en route — écran `PLT-SET-001` (HRP-048).
 *
 * `administration.entreprise.configurer` : le Propriétaire et
 * l'Administrateur, et personne d'autre. Mettre une entreprise en route, c'est
 * décider de sa structure et de ses politiques — pas une tâche qu'on délègue
 * à qui peut lire un annuaire.
 */
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  /** L'avancement, déductions faites (`CA-2`, `CA-5`). */
  @Get()
  @RequierePermission(PERMISSION_ASSISTANT)
  async etat(): Promise<EtatAssistant> {
    return this.assistant.etat();
  }

  /** Le profil de l'entreprise (étape 1). */
  @Get('profil')
  @RequierePermission(PERMISSION_ASSISTANT)
  async profil(): Promise<ProfilEntreprise> {
    return this.assistant.profil();
  }

  /** L'ajuste, et clôt l'étape par le même geste. */
  @Put('profil')
  @RequierePermission(PERMISSION_ASSISTANT)
  async modifierLeProfil(
    @Body(zodPipe(modifierProfilSchema)) body: ModifierProfilInput,
  ): Promise<ProfilEntreprise> {
    return this.assistant.modifierLeProfil(body);
  }

  /** Déclare une étape terminée ou passée. */
  @Put('etapes/:etape')
  @RequierePermission(PERMISSION_ASSISTANT)
  async declarer(
    @Param('etape', zodPipe(z.enum(ETAPES_ASSISTANT_IDS))) etape: EtapeAssistant,
    @Body(zodPipe(z.object({ statut: z.enum(STATUTS_ETAPE) }))) body: { statut: StatutEtape },
  ): Promise<EtatAssistant> {
    return this.assistant.declarer(etape, body.statut);
  }
}
