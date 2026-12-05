import { expect, test, vi } from 'vitest';
import { createSettingsExceptions } from '../../src/browser/settings-exceptions';

test('settings resolves titles only for protected tabs in the current privacy context and sends scoped edits', async () => {
  const status = {phase:'paused',version:{workerId:'background',revision:8},features: {groupingEnabled:true,deduplicationEnabled:true}, savedEnabled:false};
  const sendMessage = vi.fn(async () => ({kind:'ok',status}));
  const tabs = [
    {id:1,windowId:2,incognito:false,title:'Draft',url:'https://example.com/doc'},
    {id:3,windowId:4,incognito:true,title:'Private',url:'https://example.com/private'},
    {id:5,windowId:2,incognito:false,title:'Other',url:'https://example.com/other'}
  ];
  const getFrame = vi.fn(async () => ({documentId:'draft',url:tabs[0]!.url}));
  const api = {
    tabs: {getCurrent:async()=>({incognito:false}),query:async()=>tabs},
    storage: {session:{get:async()=>({chromeReHomeProtections:{version:1,tabs:[
      {tabId:1,incognito:false,only:'allowDuplicates'}, {tabId:3,incognito:true}
    ]}})}},webNavigation:{getFrame},runtime:{sendMessage}
  };
  const adapter = createSettingsExceptions(api as unknown as Parameters<typeof createSettingsExceptions>[0]);
  const rows = await adapter.list();
  const receipt = {tabId:1,windowId:2,incognito:false,documentId:'draft'};
  expect(rows).toEqual([{receipt,title:'Draft',skipGrouping:false,allowDuplicates:true}]);
  expect(getFrame.mock.calls).toEqual([[{tabId:1,frameId:0}]]);
  await adapter.set(rows[0]!,'allowDuplicates',false);
  expect(sendMessage.mock.calls).toEqual([[{kind:'get-status'}],[{
    kind:'set-tab-protected',expected:status.version,target:receipt,feature:'allowDuplicates',protected:false
  }]]);
});

test('settings cannot remove an exception using title or URL evidence from a different document', async () => {
  const tab = {id:9,windowId:1,incognito:false,title:'Old',url:'https://example.com/before'};
  const api = {
    tabs:{getCurrent:async()=>({incognito:false}),query:async()=>[tab]},
    storage:{session:{get:async()=>({chromeReHomeProtections:{version:1,tabs:[{tabId:9,incognito:false}]}})}},
    webNavigation:{getFrame:async()=>({url:'https://example.com/after',documentId:'another'})},
    runtime:{sendMessage:vi.fn()}
  };
  const adapter = createSettingsExceptions(api as unknown as Parameters<typeof createSettingsExceptions>[0]);
  expect(await adapter.list()).toEqual([]);
  expect(api.runtime.sendMessage).not.toHaveBeenCalled();
});
