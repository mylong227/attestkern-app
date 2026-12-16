/** 合同文本里可提取的路径引用（反引号内的路径；没有则按整体文本匹配）。 */
export class ImpactContractPaths {
  public static extract(contract: string): string[] {
    const matches = [...contract.matchAll(/`([^`\s]+)`/gu)].map((match) => match[1] ?? '');
    const paths = matches.filter((value) => value.includes('/') || value.includes('.') || value.includes('\\'));
    return paths.length > 0 ? paths : [contract];
  }
}
