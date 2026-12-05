export type ExceptionFeature = 'skipGrouping' | 'allowDuplicates';
export type ProtectedIdentity = Readonly<{ tabId: number; incognito: boolean; only?: ExceptionFeature }>;

export function isExceptionFeature(value: unknown): value is ExceptionFeature {
  return value === 'skipGrouping' || value === 'allowDuplicates';
}

export function appliesToFeature(entry: Pick<ProtectedIdentity,'only'> | undefined, feature: ExceptionFeature): boolean {
  return !!entry && (!entry.only || entry.only === feature);
}

export function tabProtection(tab: Readonly<{ id: number; incognito: boolean }>, entries: readonly ProtectedIdentity[]) {
  return entries.find(entry => entry.tabId === tab.id && entry.incognito === tab.incognito);
}

export function isProtected(tab: Readonly<{ id: number; incognito: boolean }>, entries: readonly ProtectedIdentity[], feature?: ExceptionFeature): boolean {
  const entry = tabProtection(tab, entries);
  return feature ? appliesToFeature(entry, feature) : !!entry;
}

/** Omitting "only" applies both exceptions; omitting the entry applies neither. */
export function changeProtection(previous: ProtectedIdentity | undefined, target: Pick<ProtectedIdentity, 'tabId'|'incognito'>,
  enabled: boolean, feature?: ExceptionFeature): ProtectedIdentity | undefined {
  const skipGrouping = !feature || feature === 'skipGrouping' ? enabled : appliesToFeature(previous, 'skipGrouping');
  const allowDuplicates = !feature || feature === 'allowDuplicates' ? enabled : appliesToFeature(previous, 'allowDuplicates');
  if (!skipGrouping && !allowDuplicates) return;
  return Object.freeze({ tabId: target.tabId, incognito: target.incognito,
    ...(skipGrouping && allowDuplicates ? {} : { only: skipGrouping ? 'skipGrouping' as const : 'allowDuplicates' as const }) });
}
