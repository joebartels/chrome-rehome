import { createControlClient } from '../controls/client';
import { isTabReceipt, type ExceptionFeature, type TabReceipt } from '../controls/protocol';
import { appliesToFeature } from '../planning/protections';
import { parseProtections } from '../protections/state';
import { createChromeProtectionStorage } from './protection-storage';

export type SettingsException = Readonly<{
  receipt: TabReceipt;
  title: string;
  skipGrouping: boolean;
  allowDuplicates: boolean;
}>;

export function createSettingsExceptions(api: Pick<typeof chrome, 'tabs'|'storage'|'runtime'|'webNavigation'>) {
  const storage = createChromeProtectionStorage(api);
  const client = createControlClient(api.runtime);
  return {
    async list(): Promise<readonly SettingsException[]> {
      const [page, raw] = await Promise.all([api.tabs.getCurrent(), storage.read()]);
      const state = parseProtections(raw);
      if (!page || state.kind !== 'ready') throw Error('Open-tab exceptions are unavailable.');
      const entries = new Map(state.value.tabs.filter(entry => entry.incognito === page.incognito).map(entry => [entry.tabId, entry]));
      if (!entries.size) return [];
      const tabs = await api.tabs.query({});
      const rows: SettingsException[] = [];
      for (const tab of tabs) {
        if (tab.id === undefined || tab.incognito !== page.incognito || !entries.has(tab.id)) continue;
        const entry = entries.get(tab.id)!;
        // Read the title live. The worker checks the full receipt again before a change.
        const frame = await api.webNavigation.getFrame({ tabId: tab.id, frameId: 0 }).catch(() => undefined);
        const receipt = { tabId: tab.id, windowId: tab.windowId, incognito: tab.incognito, documentId: frame?.documentId };
        if (!frame || frame.url !== tab.url || !isTabReceipt(receipt)) continue;
        rows.push({ receipt, title: tab.title || 'Untitled tab',
          skipGrouping: appliesToFeature(entry, 'skipGrouping'), allowDuplicates: appliesToFeature(entry, 'allowDuplicates') });
      }
      return rows;
    },
    async set(row: SettingsException, key: ExceptionFeature, enabled: boolean): Promise<void> {
      const { status } = await client.getStatus();
      const reply = await client.setTabProtected(status.version, row.receipt, enabled, key);
      if (reply.kind !== 'ok') throw Error('The tab or its protection changed. Check the current tab before retrying.');
    },
    subscribe(refresh: () => void) {
      const detach = storage.subscribe(refresh);
      const updated = (_tabId: number, change: chrome.tabs.OnUpdatedInfo) => {
        if (change.title !== undefined || change.status === 'complete') refresh();
      };
      api.tabs.onUpdated.addListener(updated);
      api.tabs.onRemoved.addListener(refresh);
      api.tabs.onAttached.addListener(refresh);
      return () => {
        detach();
        api.tabs.onUpdated.removeListener(updated);
        api.tabs.onRemoved.removeListener(refresh);
        api.tabs.onAttached.removeListener(refresh);
      };
    },
  };
}
