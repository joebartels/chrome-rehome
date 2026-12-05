import { historyKey, readActions, type ClosedAction, type MoveAction, type RecentAction } from './action-history';
import type { ControlReply, TargetHint } from '../controls/protocol';

type Api = Pick<typeof chrome, 'storage' | 'tabs' | 'windows' | 'tabGroups' | 'webNavigation'>;
type Location = Pick<MoveAction['to'], 'windowId' | 'groupId'> & { index?: number };

async function normalWindow(api: Api, id: number, incognito: boolean) {
  const win = await api.windows.get(id).catch(() => undefined);
  return win?.id === id && win.type === 'normal' && win.incognito === incognito;
}
async function availableGroup(api: Api, location: Location) {
  if (location.groupId === -1) return true;
  const group = await api.tabGroups.get(location.groupId).catch(() => undefined);
  return group?.windowId === location.windowId && !group.shared;
}
async function sameTab(api: Api, action: MoveAction, incognito: boolean, where: Location) {
  const frame = await api.webNavigation.getFrame({tabId: action.tabId, frameId: 0}).catch(() => null);
  const tab = await api.tabs.get(action.tabId).catch(() => undefined);
  return tab?.id === action.tabId && tab.incognito === incognito && tab.windowId === where.windowId
    && tab.groupId === where.groupId && (where.index === undefined || tab.index === where.index)
    && !tab.pinned && !tab.pendingUrl && !tab.audible && frame?.documentId === action.documentId && frame.url === tab.url
    && frame.documentLifecycle === 'active' && !frame.errorOccurred;
}
export async function canUndoMove(api: Api, action: MoveAction, incognito: boolean) {
  return await normalWindow(api, action.from.windowId, incognito) && await availableGroup(api, action.from)
    && await availableGroup(api, action.to) && await sameTab(api, action, incognito, action.to);
}
async function restoreIndex(api: Api, action: MoveAction, incognito: boolean, expectedIndex?: number) {
  const {from, tabId} = action;
  const tabs = (await api.tabs.query({windowId: from.windowId})).sort((a,b) => a.index - b.index);
  const tab = tabs.find(tab => tab.id === tabId);
  if (!tab || (expectedIndex !== undefined && tab.index !== expectedIndex) || !await availableGroup(api, from) || !await sameTab(api, action, incognito, {...from,index:tab.index})) return false;
  const siblings = tabs.filter(tab => tab.id !== tabId);
  const index = Math.min(from.index, siblings.length);
  if (tab.index === index) return true;
  const left = siblings[index-1]?.groupId;
  const right = siblings[index]?.groupId;
  // Other tabs may have formed a group across the old slot. Preserve that
  // group and the restored membership rather than split it to recover an index.
  const slotAvailable = from.groupId < 0 ? left === undefined || left < 0 || left !== right
    : left === from.groupId || right === from.groupId;
  if (!slotAvailable) return action.from.groupId !== action.to.groupId || action.from.windowId !== action.to.windowId;
  await api.tabs.move(tabId, {index});
  return sameTab(api, action, incognito, {...from,index});
}
async function undoMove(api: Api, action: MoveAction, incognito: boolean) {
  const { tabId, from, to } = action;
  if (!await canUndoMove(api, action, incognito)) return false;
  if (from.windowId !== to.windowId) {
    await api.tabs.move(tabId, { windowId: from.windowId, index: -1 });
    if (!await sameTab(api, action, incognito, { windowId: from.windowId, groupId: -1 })) return false;
  }
  const currentGroup = from.windowId === to.windowId ? to.groupId : -1;
  if (from.groupId !== currentGroup) {
    if (from.groupId === -1) await api.tabs.ungroup(tabId);
    else {
      if (!await availableGroup(api, from) || !await sameTab(api, action, incognito, {windowId: from.windowId, groupId: currentGroup})) return false;
      await api.tabs.group({ tabIds: tabId, groupId: from.groupId });
    }
  }
  return restoreIndex(api, action, incognito, from.windowId === to.windowId && from.groupId === to.groupId ? to.index : undefined);
}
type ReopenProtection = {
  allow(target: TargetHint): Promise<ControlReply>;
  isAllowed(target: TargetHint): boolean;
};
async function reopen(api: Api, action: ClosedAction, incognito: boolean, popupWindow: number, protection: ReopenProtection) {
  const windowId = await normalWindow(api, action.windowId, incognito) ? action.windowId : popupWindow;
  if (!await normalWindow(api, windowId, incognito)) return false;
  const blank = await api.tabs.create({windowId, url: 'about:blank', active: false});
  if (blank.id === undefined || blank.windowId !== windowId || blank.incognito !== incognito) return false;
  const tabId = blank.id;
  // Creation can settle before the blank document commits. Wait only for observation,
  // never retry a browser mutation or navigate a tab the user has since changed.
  for (let attempt = 0; attempt < 30; attempt++) {
    const tab = await api.tabs.get(tabId);
    if (tab.windowId !== windowId || tab.incognito !== incognito || tab.pendingUrl && tab.pendingUrl !== 'about:blank'
      || tab.url && tab.url !== 'about:blank') return false;
    if (tab.url === 'about:blank' && !tab.pendingUrl) {
      const frame = await api.webNavigation.getFrame({tabId, frameId: 0});
      if (frame?.url === 'about:blank' && frame.documentLifecycle === 'active') {
        const hint = {tabId, windowId, incognito};
        if ((await protection.allow(hint)).kind !== 'ok') return false;
        const current = await api.tabs.get(tabId);
        const latest = await api.webNavigation.getFrame({tabId, frameId: 0});
        if (current.windowId !== windowId || current.incognito !== incognito || current.pendingUrl || current.url !== 'about:blank'
          || latest?.documentId !== frame.documentId || !protection.isAllowed(hint)) return false;
        await api.tabs.update(tabId, {url: action.url, active: true});
        return true;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return false;
}

// Called on the same worker queue as automatic placement. Claim before issuing
// a browser command so overlapping popups and worker restarts cannot replay it.
export async function recoverAction(api: Api, id: string, windowId: number, incognito: boolean, protection: ReopenProtection): Promise<boolean> {
  const rows = await readActions(api.storage.session, incognito);
  const row = rows.find(action => action.id === id);
  if (!row || row.state !== 'available' || !await normalWindow(api, windowId, incognito)) return false;
  if (row.kind === 'moved' && !await canUndoMove(api, row, incognito)) return false;
  const save = (state: RecentAction['state']) => api.storage.session.set({
    [historyKey(incognito)]: rows.map(action => action.id === id ? {...action, state} : action),
  });
  await save('attempted');
  const done = row.kind === 'closed' ? await reopen(api, row, incognito, windowId, protection) : await undoMove(api, row, incognito);
  if (done) await save('done');
  return done;
}
