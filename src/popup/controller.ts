import type { Feature, SettingsEdit } from '../config/edits';
import { tabControlsReady } from '../controls/protocol';
import type { ExceptionFeature, ControlReply, ControlStatus, ControlVersion, TabReceipt, TargetHint } from '../controls/protocol';

type Client = {
  editSettings(edit: SettingsEdit): Promise<ControlReply>;
  getStatus(target?: TargetHint): Promise<ControlReply>;
  setEnabled(expected: ControlVersion, enabled: boolean): Promise<ControlReply>;
  setTabProtected(expected: ControlVersion, target: TabReceipt, value: boolean, feature?: ExceptionFeature): Promise<ControlReply>;
};
export type PopupState = Readonly<{
  connection: 'checking' | 'connected' | 'unavailable';
  status?: ControlStatus | undefined;
  target?: ControlStatus['target'] | undefined;
  targetChecking: boolean;
  targetTitle?: string | undefined;
  busy: boolean;
  message: string;
}>;
export function createPopupController(deps: {
  client: Client;
  currentTarget(): Promise<(TargetHint & { title?: string }) | undefined>;
  openSettings(): Promise<void>;
  subscribe(listener: () => void): () => void;
}) {
  let state: PopupState = Object.freeze({ connection: 'checking', targetChecking: true, busy: false, message: '' });
  let disposed = false;
  let reads = 0;
  let operation = 0;
  const listeners = new Set<(state: PopupState) => void>();
  function publish(next: PopupState): void {
    if (disposed) return;
    state = Object.freeze(next);
    for (const listener of listeners) listener(state);
  }
  function global(status: ControlStatus): ControlStatus {
    return Object.freeze({ version: Object.freeze({ ...status.version }), phase: status.phase, savedEnabled: status.savedEnabled,
      features: status.features && Object.freeze({ ...status.features }) });
  }
  function unavailable(): void {
    publish({ ...state, connection: 'unavailable', ...(state.status ? { status: { ...state.status, phase: 'unavailable' } } : {}),
      target: undefined, targetChecking: false, message: 'Status unavailable. Refresh to reconnect. No command was retried.' });
  }
  async function refresh(): Promise<void> {
    if (disposed) return;
    const request = ++reads;
    // Keep the last verified values visible; commands cannot use a target during this read.
    publish({ ...state, connection: 'checking', message: state.connection === 'unavailable' ? '' : state.message,
      targetChecking: true });
    const current = () => !disposed && reads === request;
    // The global read must render without waiting for document/selection lookup.
    const globalRead = deps.client.getStatus().then(reply => {
      if (!current()) return;
      if (state.status?.version.workerId === reply.status.version.workerId && state.status.version.revision > reply.status.version.revision) {
        publish({ ...state, connection: 'connected' });
        return;
      }
      publish({ ...state, connection: 'connected', status: global(reply.status) });
    }).catch(() => { if (current()) unavailable(); });
    try {
      const selected = await deps.currentTarget();
      if (!current()) return;
      // Titles stay in this popup; the worker accepts only browser identities as target hints.
      const hint = selected ? { tabId: selected.tabId, windowId: selected.windowId, incognito: selected.incognito } : undefined;
      const reply = hint ? await deps.client.getStatus(hint) : undefined;
      await globalRead;
      if (!current()) return;
      const receipt = reply?.status.target?.receipt;
      const matches = hint && receipt && receipt.tabId === hint.tabId && receipt.windowId === hint.windowId && receipt.incognito === hint.incognito;
      const version = reply?.status.version;
      if (state.connection === 'connected' && reply && matches && version?.workerId === state.status?.version.workerId && version!.revision >= state.status!.version.revision) {
        publish({ ...state, status: global(reply.status), target: Object.freeze({ ...reply.status.target!, receipt: Object.freeze({ ...receipt! }) }), targetChecking: false, targetTitle: selected?.title });
      } else publish({ ...state, target: undefined, targetChecking: false });
    } catch {
      await globalRead;
      if (current()) publish({ ...state, target: undefined, targetChecking: false });
    }
  }
  async function mutate(send: () => Promise<ControlReply>, expected: ControlVersion): Promise<void> {
    const id = ++operation;
    ++reads;
    publish({ ...state, busy: true, message: '' });
    try {
      const reply = await send();
      if (disposed || id !== operation) return;
      const changed = reply.status.version.workerId !== expected.workerId || state.status?.version.workerId !== expected.workerId ||
        state.status.version.revision > reply.status.version.revision;
      publish({ ...state, ...(!changed ? { status: global(reply.status) } : {}), message: changed || reply.kind === 'conflict'
        ? 'State changed. Review the refreshed status before trying again.'
        : reply.kind !== 'ok' ? 'Change could not be verified. Review status; no command was retried.' : '' });
      await refresh();
    } catch {
      if (!disposed && id === operation) { ++reads; unavailable(); }
    } finally {
      if (!disposed && id === operation) publish({ ...state, busy: false });
    }
  }
  const detach = deps.subscribe(() => { void refresh(); });
  return {
    getState: () => state,
    subscribe(listener: (state: PopupState) => void) { listeners.add(listener); listener(state); return () => { listeners.delete(listener); }; },
    refresh,
    async setEnabled(enabled: boolean): Promise<void> {
      if (disposed || state.busy || !state.status || enabled && (state.connection !== 'connected' || state.status.phase !== 'paused')) return;
      const expected = state.status.version;
      await mutate(() => deps.client.setEnabled(expected, enabled), expected);
    },
    async setFeature(feature: Feature, after: boolean): Promise<void> {
      const status = state.status;
      if (disposed || state.busy || state.connection !== 'connected' || !status?.features || !tabControlsReady(status.phase)) return;
      const before = status.features[feature];
      if (before === after) return;
      await mutate(() => deps.client.editSettings({ kind: 'feature', feature, before, after }), status.version);
    },
    async protect(value: boolean, feature?: ExceptionFeature): Promise<void> {
      if (disposed || state.busy || state.targetChecking || !state.status || !tabControlsReady(state.status.phase) || !state.target) return;
      const expected = state.status.version;
      const receipt = state.target.receipt;
      const id = ++operation;
      const selectionRead = reads;
      publish({ ...state, busy: true });
      try {
        const hint = await deps.currentTarget();
        if (disposed || id !== operation) return;
        if (reads !== selectionRead || !state.target || state.target.receipt !== receipt || !hint || hint.tabId !== receipt.tabId || hint.windowId !== receipt.windowId || hint.incognito !== receipt.incognito) {
          publish({ ...state, message: 'Current tab changed. Review the refreshed tab before trying again.' });
          await refresh(); return;
        }
        await mutate(() => deps.client.setTabProtected(expected, receipt, value, feature), expected);
      } catch { if (!disposed) unavailable(); }
      finally { if (!disposed) publish({ ...state, busy: false }); }
    },
    async openSettings(): Promise<void> {
      try { await deps.openSettings(); }
      catch { publish({ ...state, message: 'Could not open settings. Try again.' }); }
    },
    dispose() { if (disposed) return; disposed = true; ++reads; ++operation; detach(); listeners.clear(); },
  };
}
