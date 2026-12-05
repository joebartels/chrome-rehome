import { expect, it, vi } from 'vitest';
import { registerControlMessages } from '../../src/browser/control-messages';
import { recoveryWindow } from '../../src/browser/recovery-window';

const url = 'chrome-extension://self/popup/index.html';
function setup() {
  let listener!: Parameters<typeof chrome.runtime.onMessage.addListener>[0];
  const getContexts = vi.fn(async (_filter: chrome.runtime.ContextFilter) => [{windowId:-1,incognito:false}]);
  const testApi = { runtime: {id:'self',getURL:(path:string) => 'chrome-extension://self/' + path, getContexts,
    onMessage: {addListener(fn: typeof listener){ listener=fn; }}},
    windows:{get:vi.fn(async(id:number) => ({id,type:'normal',incognito:false}))} };
  const api = testApi as unknown as typeof chrome;
  const act = vi.fn();
  registerControlMessages(api.runtime, {handle:vi.fn()}, async(id,win,sender)=>{
    const window = await recoveryWindow(api,sender,win);
    if (!window) return false;
    act(id,window.id,window.incognito);
    return true;
  });
  const request = (sender:Partial<chrome.runtime.MessageSender>) => new Promise(resolve=>{
    const handled: unknown = listener({kind:'recover-action',id:'move',windowId:12}, {id:'self',url,...sender},resolve);
    if (handled !== true) resolve(false);
  });
  return {getContexts, act, request};
}
it.each([{}, {frameId:-1}, {frameId:0}])('accepts top-level toolbar Undo with omitted tab and document metadata', async sender=>{
  const f=setup();
  expect(await f.request(sender)).toBe(true);
  expect(f.getContexts).toHaveBeenCalledWith({contextTypes:['POPUP'],documentUrls:[url]});
  expect(f.act).toHaveBeenCalledExactlyOnceWith('move',12,false);
});
it('constrains lookup to the sender document when Chrome supplies it',async()=>{
  const f=setup();
  expect(await f.request({documentId:'popup-doc'})).toBe(true);
  expect(f.getContexts).toHaveBeenCalledWith({contextTypes:['POPUP'],documentUrls:[url],documentIds:['popup-doc']});
});
it.each([[],[{windowId:3,incognito:false}],[{windowId:-1,incognito:true}],
  [{windowId:-1,incognito:false},{windowId:-1,incognito:false}]])('rejects missing, mismatched or ambiguous popup contexts %#',async(...contexts)=>{
  const f=setup(); f.getContexts.mockResolvedValue(contexts);
  expect(await f.request({})).toBe(false); expect(f.act).not.toHaveBeenCalled();
});
it('binds a tab-hosted popup to its browser-provided window and privacy context',async()=>{
  const f=setup();
  const sender = (windowId:number,incognito:boolean) => ({tab:{windowId,incognito} as chrome.tabs.Tab});
  expect(await f.request(sender(13,false))).toBe(false);
  expect(await f.request(sender(12,true))).toBe(false);
  expect(await f.request(sender(12,false))).toBe(true);
  expect(f.getContexts).not.toHaveBeenCalled();
});
it.each([{frameId:1},{url:'chrome-extension://self/options/index.html'},{id:'other'}])('refuses recovery from other senders %#',async sender=>{
  const f=setup();expect(await f.request(sender)).toBe(false);expect(f.act).not.toHaveBeenCalled();
});
