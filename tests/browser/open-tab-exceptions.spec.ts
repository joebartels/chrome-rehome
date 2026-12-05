import { chromium, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('an exempt copy cannot anchor cross-window placement or suppress replacement of another copy', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chromerehome-exceptions-'));
  const extension = resolve('dist');
  const context = await chromium.launchPersistentContext(profile, {channel:'chromium', headless:true,
    args:[`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]});
  try {
    await context.route('https://exceptions.test/**', route => route.fulfill({
      contentType:'text/html', body:'<title>Exception trial</title><a href="/target">Open target</a>'
    }));
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const options = await context.newPage();
    await options.goto(`chrome-extension://${new URL(worker.url()).host}/options/index.html`);
    const target = 'https://exceptions.test/target';
    const exempt = await context.newPage(); await exempt.goto(target);
    const ordinary = await context.newPage(); await ordinary.goto('https://exceptions.test/ordinary');
    const incoming = await context.newPage(); await incoming.goto('https://exceptions.test/incoming');
    const setup = await options.evaluate(async urls => {
      const tabs = await chrome.tabs.query({});
      const find = (url:string) => tabs.find(tab => tab.url === url)!;
      const first = find(urls[0]!);
      const second = find(urls[1]!);
      const third = find(urls[2]!);
      const exemptGroup = await chrome.tabs.group({tabIds:[first.id!]});
      const secondWindow = await chrome.windows.create({tabId:second.id!, focused:false});
      const ordinaryGroup = await chrome.tabs.group({tabIds:[second.id!], createProperties:{windowId:secondWindow!.id!}});
      await chrome.windows.create({tabId:third.id!, focused:false});
      const frame = await chrome.webNavigation.getFrame({tabId:first.id!,frameId:0});
      const {status} = await chrome.runtime.sendMessage({kind:'get-status'});
      const result = await chrome.runtime.sendMessage({kind:'set-tab-protected', expected:status.version, feature:'allowDuplicates',
        protected:true, target:{tabId:first.id!, windowId:first.windowId, incognito:first.incognito, documentId:frame!.documentId}});
      return {kind:result.kind, exemptId:first.id!, ordinaryId:second.id!, winner:third.id!, exemptGroup, ordinaryGroup,
        exemptWindow:first.windowId, ordinaryWindow:secondWindow!.id!};
    }, [target,ordinary.url(),incoming.url()]);
    expect(setup.kind).toBe('ok');
    await ordinary.goto(target);
    await expect.poll(() => options.evaluate(async id => (await chrome.tabs.get(id)).status, setup.ordinaryId)).toBe('complete');
    const resume = await options.evaluate(async () => {
      const {status} = await chrome.runtime.sendMessage({kind:'get-status'});
      return (await chrome.runtime.sendMessage({kind:'set-enabled',enabled:true,expected:status.version})).kind;
    });
    expect(resume).toBe('ok');
    await incoming.getByRole('link', {name:'Open target'}).click();
    await expect.poll(() => options.evaluate(async target => (await chrome.tabs.query({})).filter(tab=>tab.url===target)
      .map(({id,windowId,groupId})=>({id,windowId,groupId})).sort((left,right)=>left.id!-right.id!),target)).toEqual([
      {id:setup.exemptId, windowId:setup.exemptWindow, groupId:setup.exemptGroup},
      {id:setup.winner, windowId:setup.ordinaryWindow, groupId:setup.ordinaryGroup}
    ].sort((left,right)=>left.id-right.id));
    expect(ordinary.isClosed()).toBe(true);
  } finally { await context.close(); await rm(profile,{recursive:true,force:true}); }
});
