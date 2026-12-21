import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  ConfigError,
  ProfileLoader,
  WorkspaceTrust,
  configFile,
  type FileConfig,
} from '../../../host/kernel/config.ts';

/** 显式 runtimeHome 配置层的输入。 */
export interface RuntimeRootConfigInput {
  /** 当前工作区根。 */
  readonly workspace: string;
  /** 已是完整 ATTESTKERN_HOME 布局的用户配置根。 */
  readonly root: string;
  /** 已定位的项目级配置路径（不存在时不传）。 */
  readonly configPath?: string | undefined;
  /** CLI 选中的 profile 名。 */
  readonly profile?: string | undefined;
}

/**
 * 按完整归属根加载分层配置（仅为显式 runtimeHome 的隔离实例使用）。
 *
 * kernel 的 `userHomedir` 约定是「OS 家目录」，会再追加 `.attestkern`；应用隔离根已是
 * 完整的 `ATTESTKERN_HOME`（存储、日志、租约都在其下），直接复用会把配置错放到
 * `<runtimeHome>/.attestkern/`。本类只改变用户层定位，仍复用内核的严格解析、profile 继承、
 * bundle 补丁与环境层；不读写宿主机用户配置或信任存储。和 ServerConfigStore 的 RPC 面一致，
 * 工作区提供的权威键始终按 restricted 过滤，不继承机器级信任授予。
 */
export class RuntimeRootConfigLoader {
  private readonly profiles = new ProfileLoader();

  /**
   * 加载并合并配置层。
   * @param input 工作区、完整用户配置根与可选项目配置/profile。
   * @returns 严格校验后的文件级配置。
   */
  public load(input: RuntimeRootConfigInput): FileConfig {
    const workspace = input.workspace;
    const layers: Partial<FileConfig>[] = [];
    const userPath = join(input.root, configFile.FILE_NAME);
    if (existsSync(userPath)) layers.push(configFile.load(userPath));
    if (input.configPath !== undefined && existsSync(input.configPath)) {
      layers.push(this.restricted(configFile.load(input.configPath), 'project', workspace));
    }
    if (input.profile !== undefined) {
      const profilePath = this.findProfile(workspace, input.profile, input.root);
      if (profilePath === undefined) {
        throw new ConfigError(
          `未找到 profile "${input.profile}"（查找 ./profiles/<name>.json 与 <runtimeHome>/profiles/<name>.json）`,
        );
      }
      const profile = this.profiles.load(profilePath);
      layers.push(
        this.isUnder(profilePath, workspace)
          ? this.restricted(profile, 'profile', workspace)
          : profile,
      );
    }
    layers.push(
      this.restricted(ConfigError.loadBundlePatchLayer(workspace), 'bundle', workspace),
    );
    layers.push(ConfigError.readEnvConfig());
    return ConfigError.mergeConfigs(...layers);
  }

  /** 按内核顺序（项目级优先、用户级回退）定位 profile。 */
  private findProfile(workspace: string, name: string, root: string): string | undefined {
    const candidates = [
      join(workspace, 'profiles', `${name}.json`),
      join(root, 'profiles', `${name}.json`),
    ];
    return candidates.find((candidate) => existsSync(candidate));
  }

  /** 使用内核权威键分类过滤工作区输入；RPC 面不授予工作区信任。 */
  private restricted(
    layer: Partial<FileConfig>,
    source: 'project' | 'profile' | 'bundle',
    workspace: string,
  ): Partial<FileConfig> {
    const decision: Parameters<typeof WorkspaceTrust.filter>[2] = {
      mode: 'restricted',
      workspace: resolve(workspace),
      configHash: '',
      requested: [],
      ignored: [],
      granted: false,
      warnings: [],
    };
    return WorkspaceTrust.filter(layer, source, decision) ?? {};
  }

  /** 与 ProfileLoader 的路径边界口径一致：解析真实路径后再判断相对位置。 */
  private isUnder(candidate: string, workspace: string): boolean {
    const root = RuntimeRootConfigLoader.physical(workspace);
    const target = RuntimeRootConfigLoader.physical(candidate);
    const rel = relative(root, target);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  }

  private static physical(path: string): string {
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  }
}
