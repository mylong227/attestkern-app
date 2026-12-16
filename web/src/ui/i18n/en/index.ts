import { EN_DELIVERY } from './Delivery.ts';
import { EN_COLLABORATION } from './Collaboration.ts';
// en 词条聚合：把各分片合为一张总表供 i18n.t 查询。新增分片在此登记一次即可。
import { EN_CONSOLE } from './Console.ts';
import { EN_DECISION } from './Decision.ts';
import { EN_COMPOSER } from './Composer.ts';
import { EN_FILES } from './Files.ts';
import { EN_IMPACT } from './Impact.ts';
import { EN_MISC } from './Misc.ts';
import { EN_MODELS_MISC } from './ModelsMisc.ts';
import { EN_SESSIONS } from './Sessions.ts';
import { EN_SETTINGS } from './Settings.ts';
import { EN_SHELL } from './Shell.ts';
import { EN_STREAM } from './Stream.ts';
import { EN_TABS_AUDIT_CHANGES } from './TabsAuditChanges.ts';
import { EN_TABS_TOOLS_VAULT } from './TabsToolsVault.ts';
import { EN_TABS_CONTROL } from './TabsControl.ts';

/** en 词条总表。键 = 中文原文；缺词条时 t() 回落中文原文（完整性由 i18nCoverage 测试兜底）。 */
export const EN: Record<string, string> = {
  ...EN_DELIVERY,
  ...EN_COLLABORATION,
  ...EN_CONSOLE,
  ...EN_DECISION,
  ...EN_COMPOSER,
  ...EN_FILES,
  ...EN_IMPACT,
  ...EN_MISC,
  ...EN_MODELS_MISC,
  ...EN_SESSIONS,
  ...EN_SETTINGS,
  ...EN_SHELL,
  ...EN_STREAM,
  ...EN_TABS_AUDIT_CHANGES,
  ...EN_TABS_TOOLS_VAULT,
  ...EN_TABS_CONTROL,
};
