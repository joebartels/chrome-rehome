import { createControlService } from '../../src/background/controls';
import { protectionFixture } from './protections';
import { createPlacementConsumer } from '../../src/background/placement';
import { createCoordinator } from '../../src/background/coordinator';
import { createNavigationTracker, type NavigationInput } from '../../src/background/navigation';
import { createConfigRepository } from '../../src/config/repository';
import { createOperationQueue } from '../../src/background/operation-queue';
import { createDiagnostics } from '../../src/diagnostics/diagnostics';
import type { PlacementSnapshot } from '../../src/planning/replacement';
import type { ReplacementPort } from '../../src/execution/replacement';
import { createReplacementJournal } from '../../src/execution/journal';
import { collectActions, type RecentAction } from '../../src/browser/action-history';
export const linkInput = (tabId = 1, timeStamp = 1, url = 'https://example.com/'): NavigationInput => ({
  tabId, timeStamp, frameId: 0, url, documentId: 'doc' + tabId,
  documentLifecycle: 'active', transitionType: 'link', transitionQualifiers: [], kind: 'committed'
});

export function placementConsumerFixture(raw: unknown, matchingFrames = false, recovery?: { initialize(): Promise<void>; isReady(): boolean }, initial?: PlacementSnapshot, protectedIds: number[] = []) {
  const tracker = createNavigationTracker();
  let tabs: PlacementSnapshot['tabs'][number][] = [...(initial?.tabs ?? [
    { id: 1, windowId: 10, index: 0, groupId: -1, pinned: false, audible: false, incognito: false, url: 'https://example.com/' },
    { id: 2, windowId: 20, index: 0, groupId: -1, pinned: false, audible: false, incognito: false, url: 'https://example.com/' }
  ])];
  let groups: PlacementSnapshot['groups'][number][] = [...(initial?.groups ?? [])];
  const frames: number[] = [];
  const mutations: number[] = [];
  const removed: number[] = [];
  let nextGroup = 3;
  function normalize() {
    tabs = [...new Set(tabs.map(tab => tab.windowId))].flatMap(windowId =>
      tabs.filter(tab => tab.windowId === windowId).sort((a,b) => a.index-b.index).map((tab,index) => ({...tab,index})));
  }
  const port: ReplacementPort = {
    async readPresentation(){return undefined;},
    async activateTab(){throw Error('unexpected activate');},
    async focusWindow(){throw Error('unexpected focus');},
    removeTab: async id => {
      removed.push(id);
      tabs = tabs.filter(tab => tab.id !== id);
      normalize();
      coordinator.forget(id);
    },
    read: async () => ({ tabs, groups }),
    readDocument: async tabId => {
      frames.push(tabId);
      const url = tabs.find(tab => tab.id === tabId)?.url;
      if (!url || (tabId === 2 && !matchingFrames)) return;
      return { tabId, documentId: 'doc' + tabId, url, documentLifecycle: 'active',
        frameType: 'outermost_frame', parentFrameId: -1, errorOccurred: false };
    },
    moveTab: async (id,windowId,index) => {
      mutations.push(id);
      const winner = tabs.find(tab => tab.id === id)!;
      const rest = tabs.filter(tab => tab.id !== id);
      const destination = rest.filter(tab => tab.windowId === windowId).sort((a,b) => a.index-b.index);
      destination.splice(index,0,{...winner,windowId,groupId:winner.windowId === windowId ? winner.groupId : -1});
      tabs = [...rest.filter(tab => tab.windowId !== windowId),...destination.map((tab,index) => ({...tab,index}))];
      normalize();
    },
    ungroupTab: async () => { throw Error('unexpected ungroup'); },
    groupTab: async (tabId, destination) => {
      mutations.push(tabId);
      if (destination.kind === 'existing') {
        tabs = tabs.map(tab => tab.id === tabId ? { ...tab, groupId: destination.groupId } : tab);
        return destination.groupId;
      }
      const groupId = nextGroup++;
      tabs = tabs.map(tab => tab.id === tabId ? { ...tab, groupId } : tab);
      groups = [...groups, { id: groupId, windowId: destination.windowId, title: '' }];
      return groupId;
    },
    setTitle: async (id, title) => {
      groups = groups.map(group => group.id === id ? { ...group, title } : group);
    }
  };
  let changed = () => {};
  let read: () => Promise<unknown> = async () => raw;
  const config = createConfigRepository({
    read: () => read(), write: async () => {},
    subscribe: listener => { changed = listener; return () => {}; }
  });
  const queue = createOperationQueue();
  const diagnostics = createDiagnostics({ enabled: true });
  const journal = createReplacementJournal({
    storage: { read: async () => undefined, write: async () => {}, clear: async () => {} },
    createOperationId: () => 'test'
  });
  const protection = protectionFixture({ version: 1, tabs: protectedIds.map(tabId => ({ tabId, incognito: false })) });
  protection.setLive(async () => tabs.map(tab => ({ tabId: tab.id, incognito: tab.incognito })));
  const controls = createControlService({ config, ...protection, workerId: 'worker', runtime: () => 'ready' });
  const actions: RecentAction[] = [];
  const coordinator = createCoordinator({ tracker, config, controls, queue, diagnostics,
    ...(recovery ? { recovery } : {}),
    consume: createPlacementConsumer({ tracker, port, journal, diagnostics, async record(plan, result) { actions.unshift(...collectActions(plan, result)); } })
  });
  return { actions, controls, protection, coordinator, tracker, config, queue, port, frames, mutations, removed, diagnostics,
    reload: (next: () => Promise<unknown>) => { read = next; changed(); }
  };
}
