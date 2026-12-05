import { isExceptionFeature, type ProtectedIdentity } from '../planning/protections';
export type ProtectionValue = Readonly<{ version: 1; tabs: readonly ProtectedIdentity[] }>;
export type ProtectionState = Readonly<{ kind: 'ready'; value: ProtectionValue }> | Readonly<{ kind: 'unavailable' }>;
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
export function parseProtections(raw: unknown): ProtectionState {
  const unavailable = Object.freeze({ kind: 'unavailable' as const });
  if (raw === undefined) raw = { version: 1, tabs: [] };
  if (!exact(raw, ['version', 'tabs']) || raw.version !== 1 || !Array.isArray(raw.tabs) || raw.tabs.length > 1000) return unavailable;
  const ids = new Set<number>(); const tabs: ProtectedIdentity[] = [];
  for (const entry of raw.tabs) {
    const scoped = entry != null && typeof entry === 'object' && Object.hasOwn(entry, 'only');
    if (!exact(entry, scoped ? ['tabId', 'incognito', 'only'] : ['tabId', 'incognito'])) return unavailable;
    const { tabId, incognito, only } = entry;
    if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0 || tabId > 2147483647 ||
      typeof incognito !== 'boolean' || ids.has(tabId) || scoped && !isExceptionFeature(only)) return unavailable;
    ids.add(tabId);
    tabs.push(Object.freeze({ tabId, incognito, ...(isExceptionFeature(only) ? { only } : {}) }));
  }
  return Object.freeze({ kind: 'ready', value: Object.freeze({ version: 1, tabs: Object.freeze(tabs) }) });
}
export { isProtected } from '../planning/protections';
export function sameProtections(a: ProtectionValue, b: ProtectionValue): boolean {
  return a.tabs.length === b.tabs.length && a.tabs.every((tab, index) => tab.tabId === b.tabs[index]!.tabId && tab.incognito === b.tabs[index]!.incognito && tab.only === b.tabs[index]!.only);
}
