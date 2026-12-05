import { expect, test } from 'vitest';
import { createPopupView, mountPopup } from '../../src/popup/view';
import type { PopupState } from '../../src/popup/controller';
const state = (phase: 'active'|'idle'|'paused'|'checking'|'unavailable'|'blocked', savedEnabled: boolean|null = true): PopupState => ({ connection: 'connected', status: { version:{workerId:'w',revision:1}, phase, savedEnabled, features: {groupingEnabled:true,deduplicationEnabled:true} }, targetChecking:false,busy:false,message:'' });
test.each(['active','paused','checking','unavailable','blocked'] as const)('renders truthful %s phase regardless of saved flag', phase => {
  const view=createPopupView(state(phase)); expect(view.heading.toLowerCase()).toContain(phase === 'unavailable' ? 'unavailable' : phase === 'blocked' ? 'blocked' : phase);
  if(phase!=='active') expect(view.heading).not.toMatch(/^Active/); expect(view.processingDisabled).toBe(phase!=='paused' && phase!=='active');
  expect(view.pauseDisabled).toBe(false);
});
test('unknown status disables mutations; busy blocks repeated commands', () => {
  expect(createPopupView({connection:'checking',targetChecking:true,busy:false,message:''})).toMatchObject({pauseDisabled:true,processingDisabled:true,protectionDisabled:true});
  expect(createPopupView({...state('active'),busy:true})).toMatchObject({pauseDisabled:true,processingDisabled:true,protectionDisabled:true});
});
test('manual protection is separate from pinned/audible exclusions and is available paused', () => {
  const value={...state('paused',false),target:{receipt:{tabId:1,windowId:2,incognito:false,documentId:'d'},protected:false,pinned:true,audible:true}};
  expect(createPopupView(value)).toMatchObject({protectionDisabled:false,skipGrouping:false,allowDuplicates:false});
  expect(createPopupView(value).targetMessage).toMatch(/pinned.*audio|audio.*pinned/i);
  expect(createPopupView({...value,target:{...value.target,protected:true}})).toMatchObject({skipGrouping:true,allowDuplicates:true});
  expect(createPopupView({...value,target:{...value.target,protected:true,only:'allowDuplicates'}})).toMatchObject({skipGrouping:false,allowDuplicates:true});
});
test('unsupported/checking target leaves global controls available; blocked has no reset advice', () => {
  expect(createPopupView(state('active'))).toMatchObject({pauseDisabled:false,protectionDisabled:true});
  expect(createPopupView(state('blocked')).description).not.toMatch(/reset|refresh.*repair/i);
});
test('mount uses stable native controls, text content, and removes subscriptions/listeners on disposal', () => {
  function el() { const events=new Map<string,()=>void>(); return {textContent:'',disabled:false,checked:false,dataset:{} as Record<string,string>,attrs:new Map<string,string>(),setAttribute(k:string,v:string){this.attrs.set(k,v);},getAttribute(k:string){return this.attrs.get(k);},addEventListener(n:string,f:()=>void){events.set(n,f);},removeEventListener(n:string){events.delete(n);},events}; }
  const elements={tabTitle:el(),heading:el(),description:el(),message:el(),targetMessage:el(),pause:el(),processing:el(),groupingEnabled:el(),deduplicationEnabled:el(),skipGrouping:el(),allowDuplicates:el(),refresh:el(),settings:el()};
  let render!:(state:PopupState)=>void; const calls:string[]=[];
  const controller={subscribe(f:typeof render){render=f;f(state('paused',false));return()=>calls.push('detach');},setFeature:async(k:string,v:boolean)=>{calls.push(k+':'+v);},setEnabled:async(v:boolean)=>{calls.push(String(v));},protect:async()=>{},refresh:async()=>{},openSettings:async()=>{},dispose(){calls.push('dispose');}};
  const mounted=mountPopup(elements as unknown as Parameters<typeof mountPopup>[0],controller);
  elements.processing.events.get('click')!(); expect(calls).toContain('true');
  elements.groupingEnabled.events.get('click')!(); expect(calls).toContain('groupingEnabled:false');
  elements.deduplicationEnabled.events.get('click')!(); expect(calls).toContain('deduplicationEnabled:false');
  render({...state('unavailable'),message:'<script>literal</script>'}); expect(elements.message.textContent).toBe('<script>literal</script>');
  expect(elements.pause.disabled).toBe(false); mounted.dispose(); expect(calls).toContain('detach'); expect(elements.processing.events.size).toBe(0);
});

test('pending mutation keeps the last verified phase visible and blocks further input',()=>{
  const view=createPopupView({...state('paused',false),busy:true});
  expect(view.heading).toBe('Paused');
  expect(view.description).toMatch(/paused/);
  expect(view.message).toBe('');
  expect(view.processingDisabled).toBe(true);
});

test('failed first connection shows reconnect guidance without claiming an available Pause', () => {
  const view = createPopupView({ connection: 'unavailable', targetChecking: false, busy: false, message: '' });
  expect(view.heading).toMatch(/unavailable/i); expect(view.heading).not.toMatch(/checking/i);
  expect(view.description).toMatch(/refresh.*reconnect/i);
  expect(view.description).not.toMatch(/Pause may safely/i);
  expect(view).toMatchObject({ pauseDisabled: true, processingDisabled: true, protectionDisabled: true, severity: 'error' });
  expect(view.targetMessage).not.toMatch(/Global Pause remains available/i);
});
test('a verified worker identity keeps explicit Pause available when tab protection is unavailable', () => {
  const known = { ...state('unavailable'), connection: 'unavailable' as const };
  expect(createPopupView(known)).toMatchObject({ targetMessage:'Tab protection is unavailable on this page.', pauseDisabled:false, processingDisabled:true });
  expect(createPopupView(known).description).toMatch(/Explicit Pause may safely/i);
  expect(createPopupView({ ...known, busy: true }).pauseDisabled).toBe(true);
});

test('both disabled features show how to resume processing without misreporting global Pause', () => {
  const view = createPopupView({...state('idle'),target:{receipt:{tabId:1,windowId:2,incognito:false,documentId:'d'},protected:false,pinned:false,audible:false}});
  expect(view.heading).toBe('Both features are off');
  expect(view.description).toContain('Turn on auto-grouping');
  expect(view).toMatchObject({pauseDisabled:false,processingDisabled:false,protectionDisabled:false});
});
