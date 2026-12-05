import { expect, it, vi } from 'vitest';
import { recoverAction, canUndoMove } from '../../src/browser/action-recovery';
import { historyKey, readActions, type RecentAction, type MoveAction } from '../../src/browser/action-history';

const common = { id: 'one', time: 10, state: 'available' as const, title: 'A page', site: 'example.test' };
const closed = { ...common, kind: 'closed' as const, url: 'https://example.test/page?q=1#s', windowId: 5 };
const moved: MoveAction = { ...common, kind:'moved', tabId: 9, documentId: 'doc',
  from: {windowId:5,groupId:-1,index:2,group:'Ungrouped'}, to:{windowId:5,groupId:8,index:3,group:'Work'} };
function setup(row: RecentAction) {
  const stored: Record<string, unknown> = { [historyKey(false)]: [row] };
  const session = { get: async () => structuredClone(stored), set: vi.fn(async (changes: object) => {Object.assign(stored,structuredClone(changes));}) };
  const tab = { id:9, incognito:false, windowId:5, groupId:8, index:3, url:'https://example.test/', pinned:false, audible:false };
  const frame = {url:tab.url, documentId:'doc',documentLifecycle:'active',errorOccurred:false};
  const getFrame = vi.fn(async () => ({...frame}));
  const api = {
    tabs:{
      get: vi.fn(async () => ({...tab})),
      query: vi.fn(async () => [{...tab},{id:20,index:0,groupId:-1},{id:21,index:1,groupId:-1},{id:22,index:4,groupId:-1}]),
      create: vi.fn(async () => {tab.url = frame.url = 'about:blank';return {...tab};}),
      update: vi.fn(async (_id: number, update: {url:string}) => {tab.url = update.url;return {...tab};}),
      ungroup: vi.fn(async () => {tab.groupId=-1;}),
      group: vi.fn(async (params:{groupId:number}) => {tab.groupId=params.groupId;return tab.groupId;}),
      move: vi.fn(async (_id:number, location:{windowId?:number;index:number}) => {
        if (location.windowId !== undefined) {tab.windowId=location.windowId;tab.groupId=-1;} tab.index=location.index;return {...tab};
      }),
    },
    windows: {get: vi.fn(async (id:number) => ({id, type:'normal', incognito:false}))},
    tabGroups: {get:vi.fn(async () => ({windowId:5,shared:false}))}, webNavigation: {getFrame}, storage:{session},
  };
  const protect = vi.fn(async () => ({kind:'ok' as const, status:{phase:'paused' as const,version:{workerId:'w',revision:1},savedEnabled:false,features:null}}));
  const browser = api as unknown as Parameters<typeof recoverAction>[0];
  const protection = { allow: protect, isAllowed: vi.fn(() => true) };
  const recover = () => recoverAction(browser,row.id,5,false,protection);
  return {api,browser,session,stored,protect,protection,tab,frame,getFrame,recover};
}
it('reopens the exact address only after claiming the action and verifying duplicate protection', async () => {
  const f=setup(closed);
  expect(await f.recover()).toBe(true);
  expect(f.api.tabs.create).toHaveBeenCalledWith({windowId:5,url:'about:blank',active:false});
  expect(f.protect).toHaveBeenCalledWith({tabId:9,windowId:5,incognito:false});
  expect(f.session.set.mock.invocationCallOrder[0]).toBeLessThan(f.api.tabs.create.mock.invocationCallOrder[0]!);
  expect(f.protect.mock.invocationCallOrder[0]).toBeLessThan(f.api.tabs.update.mock.invocationCallOrder[0]!);
  expect(f.api.tabs.update).toHaveBeenCalledWith(9,{url:closed.url,active:true});
  expect(f.stored[historyKey(false)]).toMatchObject([{state:'done'}]);
  expect(await f.recover()).toBe(false); expect(f.api.tabs.create).toHaveBeenCalledTimes(1);
});
it('an uncertain response cannot cause another restore after worker restart', async () => {
  const f=setup(closed); f.api.tabs.update.mockRejectedValueOnce(Error('lost response'));
  await expect(f.recover()).rejects.toThrow();
  expect(f.stored[historyKey(false)]).toMatchObject([{state:'attempted'}]);
  expect(await f.recover()).toBe(false);expect(f.api.tabs.create).toHaveBeenCalledTimes(1);
});
it('does not navigate when protection fails or when the new tab changed documents', async () => {
  for (const changed of [false,true]) {
    const f=setup(closed);
    if (changed) f.getFrame.mockResolvedValueOnce({...f.frame,url:'about:blank',documentId:'old'});
    else f.protect.mockRejectedValueOnce(Error('failed to protect'));
    await expect(f.recover().catch(()=>false)).resolves.toBe(false);
    expect(f.api.tabs.update).not.toHaveBeenCalled();
  }
});
it('restores an ungrouped or existing group destination once', async () => {
  for (const groupId of [-1,4]) {
    const f=setup({...moved,from:{...moved.from,groupId}});
    expect(await f.recover()).toBe(true);expect(f.tab.groupId).toBe(groupId);
    expect(await f.recover()).toBe(false);
  }
});
it('restores cross-window placement only to the original normal window', async () => {
  const f=setup({...moved,from:{...moved.from,windowId:6}});
  expect(await f.recover()).toBe(true);expect(f.tab).toMatchObject({windowId:6,groupId:-1,index:2});
});
it.each(['regrouped','reordered','navigated','pinned','shared','private','window gone'])('declines undo after %s', async reason => {
  const f=setup(moved);
  if (reason==='regrouped') f.tab.groupId=4;
  if (reason==='reordered') f.tab.index=0;
  if (reason==='navigated') f.frame.documentId='later';
  if (reason==='pinned') f.tab.pinned=true;
  if (reason==='shared') f.api.tabGroups.get.mockResolvedValue({windowId:5,shared:true});
  if (reason==='private') f.tab.incognito=true;
  if (reason==='window gone') f.api.windows.get.mockRejectedValue(Error());
  expect(await canUndoMove(f.browser,moved,false)).toBe(false);
  expect(await f.recover()).toBe(false);
  expect(f.api.tabs.move).not.toHaveBeenCalled();expect(f.api.tabs.ungroup).not.toHaveBeenCalled();
  expect(f.session.set).not.toHaveBeenCalled();
});
it('a request from another privacy context cannot claim even a known action ID', async () => {
  const f=setup(closed);
  expect(await recoverAction(f.browser,closed.id,5,true,f.protection)).toBe(false);
  expect(f.api.tabs.create).not.toHaveBeenCalled();
});
it.each(['file:///tmp/page','chrome://settings','https://user:password@example.test/'])('rejects invalid stored reopen target %s', async url => {
  const f=setup({...closed,url});
  await expect(readActions(f.browser.storage.session,false)).rejects.toThrow('Invalid action history');
  await expect(f.recover()).rejects.toThrow();
  expect(f.api.tabs.create).not.toHaveBeenCalled();
});

it('checks the saved exception again before issuing the navigation', async () => {
  const f = setup(closed); f.protection.isAllowed.mockReturnValue(false);
  expect(await f.recover()).toBe(false);
  expect(f.api.tabs.update).not.toHaveBeenCalled();
});
