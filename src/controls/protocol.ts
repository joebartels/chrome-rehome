import { isExceptionFeature, type ExceptionFeature, type ProtectedIdentity } from '../planning/protections';
import type { Config } from '../config/schema';
import { parseSettingsEdit, type SettingsEdit } from '../config/edits';

export type ControlVersion = Readonly<{ workerId: string; revision: number }>;
export type TargetHint = Readonly<{ tabId: number; windowId: number; incognito: boolean }>;
export type TargetSnapshot = Readonly<{ receipt: TabReceipt; audible: boolean; pinned: boolean }>;
export type TabReceipt = Readonly<{ tabId: number; windowId: number; incognito: boolean; documentId: string }>;
export type { ExceptionFeature, ProtectedIdentity };
export type ControlCommand =
  | Readonly<{ kind: 'get-status'; target?: TargetHint }>
  | Readonly<{ kind: 'set-enabled'; expected: ControlVersion; enabled: boolean }>
  | Readonly<{ kind: 'set-tab-protected'; expected: ControlVersion; target: TabReceipt; protected: boolean; feature?: ExceptionFeature }>
  | Readonly<{ kind: 'edit-settings'; edit: SettingsEdit }>;
export type ControlStatus = Readonly<{
  version: ControlVersion;
  phase: 'checking' | 'active' | 'idle' | 'paused' | 'unavailable' | 'blocked';
  savedEnabled: boolean | null;
  features: Readonly<Pick<Config, 'groupingEnabled' | 'deduplicationEnabled'>> | null;
  target?: TargetSnapshot & Readonly<{ protected: boolean; only?: ExceptionFeature }>;
}>;
export function tabControlsReady(phase: ControlStatus['phase']): boolean {
  return phase === 'active' || phase === 'idle' || phase === 'paused';
}
export type ControlReply = Readonly<{ kind: 'ok' | 'invalid' | 'conflict' | 'unavailable'; status: ControlStatus }>;
export type ControlCapture = Readonly<{
  generation: number; configRevision: number; config: Config; protectedTabs: readonly ProtectedIdentity[];
}>;

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\p{Cc}/u.test(value);
}
function integer(value: unknown, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}
function version(value: unknown): value is ControlVersion {
  return exact(value, ['workerId', 'revision']) && text(value.workerId) && integer(value.revision);
}
export function isTargetHint(value: unknown): value is TargetHint {
  return exact(value, ['tabId', 'windowId', 'incognito']) && integer(value.tabId, 2147483647) &&
    integer(value.windowId, 2147483647) && typeof value.incognito === 'boolean';
}
export function isTabReceipt(value: unknown): value is TabReceipt {
  return exact(value, ['tabId', 'windowId', 'incognito', 'documentId']) && integer(value.tabId, 2147483647) &&
    integer(value.windowId, 2147483647) && typeof value.incognito === 'boolean' && text(value.documentId);
}
export function parseControlCommand(raw: unknown): ControlCommand | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const value = raw as Record<string, unknown>;
  if (value.kind === 'get-status') {
    if (Object.hasOwn(value, 'kind') && Reflect.ownKeys(value).length === 1) return Object.freeze({ kind: 'get-status' });
    return exact(value, ['kind', 'target']) && isTargetHint(value.target)
      ? Object.freeze({ kind: 'get-status', target: Object.freeze({ ...value.target }) }) : undefined;
  }
  if (value.kind === 'edit-settings') {
    if (!exact(value, ['kind', 'edit'])) return;
    const edit = parseSettingsEdit(value.edit);
    return edit && { kind: 'edit-settings', edit };
  }
  if (!('expected' in value) || !version(value.expected)) return;
  const expected = Object.freeze({ ...value.expected });
  switch (value.kind) {
    case 'set-enabled': return exact(value, ['kind', 'expected', 'enabled']) && typeof value.enabled === 'boolean'
      ? Object.freeze({ kind: 'set-enabled', expected, enabled: value.enabled }) : undefined;
    case 'set-tab-protected': {
      const keys = ['kind', 'expected', 'target', 'protected'];
      if (Object.hasOwn(value, 'feature')) keys.push('feature');
      if (!exact(value, keys) || !isTabReceipt(value.target) || typeof value.protected !== 'boolean' ||
        ('feature' in value && !isExceptionFeature(value.feature))) return;
      return Object.freeze({ kind: 'set-tab-protected', expected, target: Object.freeze({ ...value.target }), protected: value.protected,
        ...(isExceptionFeature(value.feature) ? { feature: value.feature } : {}) });
    }
  }
}
function isStatusTarget(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const keys = ['receipt', 'protected', 'audible', 'pinned'];
  if (Object.hasOwn(value, 'only')) keys.push('only');
  return exact(value, keys) && isTabReceipt(value.receipt) && typeof value.protected === 'boolean' &&
    typeof value.audible === 'boolean' && typeof value.pinned === 'boolean' &&
    (!('only' in value) || value.protected && isExceptionFeature(value.only));
}

export function isControlReply(value: unknown): value is ControlReply {
  if (!exact(value, ['kind', 'status']) || !['ok', 'invalid', 'conflict', 'unavailable'].includes(value.kind as string)) return false;
  const status = value.status;
  if (!exact(status, status && typeof status === 'object' && 'target' in status
    ? ['version', 'phase', 'features', 'savedEnabled', 'target'] : ['version', 'phase', 'features', 'savedEnabled'])) return false;
  return version(status.version) && ['checking', 'active', 'idle', 'paused', 'unavailable', 'blocked'].includes(status.phase as string) &&
    (status.features === null || exact(status.features, ['groupingEnabled', 'deduplicationEnabled']) &&
      typeof status.features.groupingEnabled === 'boolean' && typeof status.features.deduplicationEnabled === 'boolean') &&
    (status.savedEnabled === null || typeof status.savedEnabled === 'boolean') &&
    (!Object.hasOwn(status, 'target') || isStatusTarget(status.target));
}
