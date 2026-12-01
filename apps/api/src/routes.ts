/**
 * Route registry: every module's routes are registered here. Adding a module
 * means adding its manifest to modules/manifests.ts and its routes below.
 */
import type { App, AppDeps } from './http/app.js';
import { registerSystemRoutes } from './http/routes-system.js';
import { registerAuthRoutes } from './iam/routes-auth.js';
import { registerUserRoutes } from './iam/routes-users.js';
import { registerPlatformRoutes } from './platform/routes.js';
import { registerAuditRoutes } from './audit/routes.js';
import { registerRegistryRoutes } from './registry/routes.js';
import { registerCitizenRoutes } from './citizen/routes.js';
import { registerOrgRoutes } from './org/routes.js';
import { registerIntakeRoutes } from './intake/routes.js';
import { registerPublicIntakeRoutes } from './intake/public.js';
import { registerVoiceRoutes } from './intake/voice.js';
import { registerIntakePhase5cRoutes } from './intake/phase5c.js';
import { registerCaseRoutes } from './case/routes.js';
import { registerAccountabilityRoutes } from './accountability/routes.js';
import { registerMediaRoutes } from './media/routes.js';
import { registerNotifyRoutes } from './notify/routes.js';
import { registerAppealRoutes } from './appeal/routes.js';
import { registerConsentRoutes } from './consent/routes.js';
import { registerRegistryPhase5Routes } from './registry/phase5.js';
import { registerLgdRoutes } from './platform/lgd.js';
import { registerIamPhase5Routes } from './iam/phase5.js';
import { registerLadderRoutes } from './case/ladder.js';
import { registerLimitRoutes } from './intake/limits.js';
import { registerAiRoutes } from './ai/routes.js';
import { registerIntegRoutes } from './integ/routes.js';
import { registerOpenApi } from './http/openapi.js';

export function registerRoutes(app: App, deps: AppDeps): void {
  // First, so it sees every route registered after it.
  registerOpenApi(app, { version: '0.6.0' });
  registerSystemRoutes(app, deps);
  registerAuthRoutes(app, deps);
  registerUserRoutes(app, deps);
  registerPlatformRoutes(app, deps);
  registerAuditRoutes(app, deps);
  registerRegistryRoutes(app, deps);
  registerCitizenRoutes(app, deps);
  registerOrgRoutes(app, deps);
  registerIntakeRoutes(app, deps);
  registerPublicIntakeRoutes(app, deps);
  registerVoiceRoutes(app, deps);
  registerIntakePhase5cRoutes(app, deps);
  registerCaseRoutes(app, deps);
  registerAccountabilityRoutes(app, deps);
  registerMediaRoutes(app, deps);
  registerNotifyRoutes(app, deps);
  registerAppealRoutes(app, deps);
  registerConsentRoutes(app, deps);
  registerRegistryPhase5Routes(app, deps);
  registerLgdRoutes(app, deps);
  registerIamPhase5Routes(app, deps);
  registerLadderRoutes(app, deps);
  registerLimitRoutes(app, deps);
  registerAiRoutes(app, deps);
  registerIntegRoutes(app, deps);
}
