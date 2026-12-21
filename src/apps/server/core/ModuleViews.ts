import type { ServerServices } from './ServerServices.ts';
import type { ModuleDependencyViews } from './ModuleDependencies.ts';
import { createCoreModuleViews } from './CoreModuleViews.ts';
import { createKnowledgeModuleViews } from './KnowledgeModuleViews.ts';
import { createSettingsModuleViews } from './SettingsModuleViews.ts';

/** Composition-root adapter building one final narrow view per module. */
export class ModuleViews {
  private readonly views: ModuleDependencyViews;

  public constructor(services: ServerServices) {
    this.views = {
      ...createCoreModuleViews(services),
      ...createKnowledgeModuleViews(services),
      ...createSettingsModuleViews(services),
    };
  }

  /** Final narrow views handed to built-in factories (never the facade). */
  public get values(): ModuleDependencyViews {
    return this.views;
  }
}
