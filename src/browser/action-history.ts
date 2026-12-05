import type { ReplacementResult } from '../execution/replacement';
import type { PlacementSnapshot, ReplacementPlan } from '../planning/replacement';

export const historyKey = (incognito: boolean) => incognito ? 'chromeReHomePrivateActions' : 'chromeReHomeActions';
const limit = 12;
type Position = { windowId: number; groupId: number; index: number; group: string };
type Common = { id: string; time: number; title: string; site: string; state: 'available' | 'attempted' | 'done' };
export type ClosedAction = Common & { kind: 'closed'; url: string; windowId: number };
export type MoveAction = Common & { kind: 'moved'; tabId: number; documentId: string; from: Position; to: Position };
export type RecentAction = ClosedAction | MoveAction;
type Session = Pick<typeof chrome.storage.session, 'get' | 'set'>;

function integer(value: unknown, min = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}
function position(value: unknown): value is Position {
  const p = value as Partial<Position> | null;
  return !!p && integer(p.windowId) && integer(p.groupId, -1) && integer(p.index) && typeof p.group === 'string';
}
function webUrl(text: unknown): URL | undefined {
  if (typeof text !== 'string' || text.length > 65536) return;
  try {
    const url = new URL(text);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Only web addresses can be reopened. */ }
}
function valid(value: unknown): value is RecentAction {
  const a = value as RecentAction | null;
  return !!a && typeof a.id === 'string' && a.id.length > 0 && a.id.length <= 64 && integer(a.time) && a.time <= 8640000000000000 && typeof a.title === 'string' && typeof a.site === 'string'
    && ['available','attempted','done'].includes(a.state) && (a.kind === 'closed' ? integer(a.windowId) && !!webUrl(a.url)
      : a.kind === 'moved' && integer(a.tabId) && typeof a.documentId === 'string' && !!a.documentId && position(a.from) && position(a.to));
}
export async function readActions(session: Session, incognito: boolean): Promise<RecentAction[]> {
  const key = historyKey(incognito);
  const value: unknown = (await session.get(key))[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit || !value.every(valid) || new Set(value.map(a => a.id)).size !== value.length) {
    throw Error('Invalid action history.');
  }
  return value;
}
export function collectActions(plan: ReplacementPlan, result: ReplacementResult): RecentAction[] {
  const actions: RecentAction[] = [];
  const before = plan.baseline;
  function labels(id: number) {
    const tab = before.tabs.find(tab => tab.id === id);
    const url = webUrl(tab?.url);
    if (!url) return;
    return { id: crypto.randomUUID(), state: 'available' as const, time: Date.now(),
      title: tab?.title?.trim().slice(0, 256) || url.hostname, site: url.hostname };
  }
  function location(tab: Omit<Position, 'group'>, snapshot: PlacementSnapshot): Position {
    return { windowId: tab.windowId, groupId: tab.groupId, index: tab.index, group: tab.groupId === -1 ? 'Ungrouped'
      : snapshot.groups.find(group => group.id === tab.groupId)?.title?.slice(0, 128) || 'Unnamed group' };
  }
  const placed = result.placement;
  const winner = plan.winner;
  if (placed?.kind === 'placed' && winner.document) {
    const from = location(winner.tab, before);
    const to = location(placed, placed.snapshot);
    // The executor verifies placement before it removes older duplicates.
    to.index -= placed.snapshot.tabs.filter(tab => tab.windowId === to.windowId && tab.index < placed.index && result.removedTabIds.includes(tab.id)).length;
    const label = labels(winner.tab.id);
    if (label && (from.windowId !== to.windowId || from.groupId !== to.groupId || from.index !== to.index)) {
      actions.push({ ...label, kind: 'moved', tabId: winner.tab.id, documentId: winner.document.documentId, from, to });
    }
  }
  for (const id of result.removedTabIds) {
    const tab = before.tabs.find(tab => tab.id === id);
    const label = labels(id);
    if (tab?.url && label) actions.push({ ...label, kind: 'closed', url: tab.url, windowId: tab.windowId });
  }
  return actions.reverse();
}
// The worker serializes writes with placement and user-requested recovery.
export async function recordActions(session: Session, plan: ReplacementPlan, result: ReplacementResult) {
  const actions = collectActions(plan, result);
  if (!actions.length) return;
  const privateWindow = plan.winner.tab.incognito;
  const existing = await readActions(session, privateWindow);
  await session.set({ [historyKey(privateWindow)]: [...actions, ...existing].slice(0, limit) });
}
