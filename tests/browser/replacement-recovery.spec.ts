import { gateOutcome, recoveryHandled, sameRealmHandled, type Admission, type Completion, type Foreground } from './recovery-observations';
import { activateOwnedBrowser, ownedBrowserFocus } from './owned-browser-focus';
import { test, expect, chromium, type BrowserContext, type Page, type Worker, type TestInfo } from '@playwright/test';
import { createServer } from 'node:http';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import type { ReplacementJournal } from '../../src/execution/journal';
const key = 'chromeReHomeReplacementJournal';
const controlKey = 'chromeReHomeFixtureControl';
let server: ReturnType<typeof createServer>;
let origin: string;

test.beforeAll(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url!, 'http://fixture.test');
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<title>Recovery trial</title><a href="${path.searchParams.get('to') ?? '/target'}">Navigate</a>`);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()));
});

type Trial = {
  context: BrowserContext;
  options: Page;
  worker: Worker;
  extensionId: string;
};

async function evidence(info: TestInfo, name: string, value: unknown) {
  const path = info.outputPath(name + '.json');
  await writeFile(path, JSON.stringify(value, null, 2));
  await info.attach(name, { path, contentType: 'application/json' });
}

async function trial(fixture: boolean, run: (f: Trial) => Promise<void>, headed = false) {
  const root = await mkdtemp(join(tmpdir(), 'chromerehome-recovery-'));
  let context: BrowserContext | undefined;
  try {
    let extension = resolve('dist');
    if (fixture) {
      extension = join(root, 'extension');
      await cp(resolve('dist'), extension, { recursive: true });
      await build({
        entryPoints: [resolve('tests/browser/replacement-recovery-fixture.ts')],
        outfile: join(extension, 'background/index.js'),
        bundle: true,
        format: 'esm',
        target: 'chrome120'
      });
    }
    context = await chromium.launchPersistentContext(join(root, 'profile'), {
      channel: 'chromium',
      headless: !headed,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
    });
    if (headed) await activateOwnedBrowser(context);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/index.html`);
    await expect(options.getByRole('status')).toContainText('are paused');
    await run({ context, options, worker, extensionId });
  } finally {
    await context?.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function tabs(options: Page) {
  return options.evaluate(() => chrome.tabs.query({ windowType: 'normal' }));
}

async function config(options: Page, title?: string, enabled = true) {
  await options.evaluate(({ origin, title, enabled }) => chrome.storage.local.set({
    chromeReHomeConfig: {
      schemaVersion: 4,
      enabled,
      groupingRules: title ? [{ enabled: true, pattern: origin + '/*', group: title }] : [],
      duplicateRules: []
    }
  }), { origin, title, enabled });
  await expect(options.getByRole('status')).toContainText(enabled ? 'are on' : 'are paused');
}

async function scenario(f: Trial, target = '/target') {
  const older = await f.context.newPage();
  await older.goto(origin + target);
  const oldId = (await tabs(f.options)).find(t => t.url === origin + target)!.id!;
  const winner = await f.context.newPage();
  await winner.goto(origin + '/before?to=' + target);
  const winnerId = (await tabs(f.options)).find(t => t.url === winner.url())!.id!;
  return { older, oldId, winner, winnerId };
}

async function journal(options: Page) {
  return options.evaluate(async (key) => (await chrome.storage.session.get(key))[key], key);
}

async function seed(options: Page, winnerId: number, oldId: number, kind: string) {
  return options.evaluate(async ({ key, winnerId, oldId, kind }) => {
    const winner = await chrome.tabs.get(winnerId);
    const older = await chrome.tabs.get(oldId);
    const document = await chrome.webNavigation.getFrame({ tabId: winnerId, frameId: 0 });
    const oldDocument = await chrome.webNavigation.getFrame({ tabId: oldId, frameId: 0 });
    const pendingKinds = ['ungroup', 'move', 'group', 'title', 'remove', 'activate', 'focus'];
    const raw = {
      version: ['activate','focus','settled-activate','settled-focus'].includes(kind) ? 2 : 1,
      operationId: crypto.randomUUID(),
      participants: [
        { tabId: winnerId, incognito: winner.incognito, documentId: document!.documentId },
        { tabId: oldId, incognito: older.incognito, documentId: oldDocument!.documentId }
      ],
      completedPhase: kind.startsWith('settled-') ? kind.slice(8) : kind === 'remove' || kind === 'placed' ? 'placed' : kind === 'removed' ? 'removed' : 'prepared',
      sequence: pendingKinds.includes(kind) || kind === 'removed' || kind.startsWith('settled-') ? 1 : 0,
      pending: pendingKinds.includes(kind) ? { sequence: 1, kind, tabId: kind === 'remove' ? oldId : winnerId } : null,
      removedTabIds: kind === 'removed' ? [oldId] : [],
      terminal: null
    };
    if (kind === 'future')
      raw.version = 99;
    if (kind === 'malformed')
      Object.assign(raw, { secret: 'unexpected' });
    await chrome.storage.session.set({ [key]: raw });
    return raw;
  }, { key, winnerId, oldId, kind });
}

async function stop(f: Trial) {
  const oldRealm = await f.worker.evaluate(() => (Reflect.get(globalThis, '__recoveryCompletion') as Completion | undefined)?.realm);
  await f.worker.evaluate(() => {
    Object.defineProperty(globalThis, '__recoveryOldRealm', { value: true });
  });
  const cdp = await f.context.newCDPSession(f.options);
  type Version = {
    versionId: string;
    scriptURL: string;
    runningStatus: string;
    targetId?: string;
  };
  const versions = new Map<string, Version>();
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions: changed }: { versions: Version[] }) => {
    for (const version of changed)
      versions.set(version.versionId, version);
  });
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => [...versions.values()].find(v =>
    v.scriptURL.startsWith(`chrome-extension://${f.extensionId}/`) && v.runningStatus === 'running'
  )).toBeTruthy();
  const original = [...versions.values()].find(v =>
    v.scriptURL.startsWith(`chrome-extension://${f.extensionId}/`) && v.runningStatus === 'running'
  )!;
  await cdp.send('ServiceWorker.stopWorker', { versionId: original.versionId });
  await expect.poll(() => versions.get(original.versionId)?.runningStatus).toBe('stopped');
  return {
    async restarted(info: TestInfo, wake?: {page: Page; url: string}) {
      await expect.poll(() => versions.get(original.versionId)?.runningStatus).toBe('running');
      expect(await f.worker.evaluate(() => Reflect.has(globalThis, '__recoveryOldRealm'))).toBe(false);
      let completion: Completion | undefined;
      if (wake) {
        if (!oldRealm) throw Error('Missing original fixture realm');
        await wake.page.waitForURL(wake.url);
        const identity = await f.options.evaluate(async url => {
          const tab = (await chrome.tabs.query({windowType:'normal'})).find(tab => tab.url === url)!;
          const frame = await chrome.webNavigation.getFrame({tabId: tab.id!, frameId: 0});
          return {tabId: tab.id!, url, documentId: frame!.documentId, kind:'committed'};
        }, wake.url);
        await expect.poll(async () => {
          completion = await f.worker.evaluate(() => Reflect.get(globalThis, '__recoveryCompletion') as Completion);
          return recoveryHandled(oldRealm, identity, completion);
        }).toBe(true);
      }
      await evidence(info, 'actual-worker-restart', {
        chromium: f.context.browser()!.version(),
        stoppedVersion: original.versionId,
        originalTarget: original.targetId,
        restartedTarget: versions.get(original.versionId)?.targetId,
        observedStopped: true,
        freshRealm: true,
        oldRealm,
        completion
      });
      await cdp.detach();
    }
  };
}

for (const kind of ['ungroup', 'move', 'group', 'title', 'remove', 'activate', 'focus', 'future', 'malformed']) {
  test(`seeded production recovery quarantines ${kind} byte-for-byte across real worker restart`, async ({}, info) => trial(false, async (f) => {
    const s = await scenario(f);
    await config(f.options);
    const raw = await seed(f.options, s.winnerId, s.oldId, kind);
    const bytes = JSON.stringify(await journal(f.options));
    const before = await tabs(f.options);
    const worker = await stop(f);
    await s.winner.getByRole('link').click();
    await worker.restarted(info);
    const second = await f.context.newPage();
    await second.goto(origin + '/second-before');
    const secondIdentity = await f.options.evaluate(async url => {
      const tab = (await chrome.tabs.query({windowType:'normal'})).find(tab => tab.url === url)!;
      return {tabId: tab.id!, documentId: (await chrome.webNavigation.getFrame({tabId:tab.id!,frameId:0}))!.documentId};
    }, second.url());
    await second.getByRole('link').click();
    await second.waitForURL(origin + '/target');
    await expect.poll(() => f.options.evaluate(async () => {
      const reply = await chrome.runtime.sendMessage({kind: 'get-status'});
      return reply.status.phase;
    })).toBe('blocked');
    const committed = await f.options.evaluate(async ids => Promise.all(ids.map(tabId =>
      chrome.webNavigation.getFrame({tabId, frameId:0}))), [s.winnerId,secondIdentity.tabId]);
    expect(committed.map(frame => frame!.url)).toEqual([origin + '/target', origin + '/target']);
    expect(committed[0]!.documentId).not.toBe(raw.participants[0]!.documentId);
    expect(committed[1]!.documentId).not.toBe(secondIdentity.documentId);
    expect(JSON.stringify(await journal(f.options))).toBe(bytes);
    const after = await tabs(f.options);
    expect(after.find(t => t.id === s.winnerId)).toMatchObject({
      windowId: before.find(t => t.id === s.winnerId)!.windowId,
      groupId: -1,
      index: before.find(t => t.id === s.winnerId)!.index
    });
    expect(after.some(t => t.id === s.oldId)).toBe(true);
    expect(after.some(t => t.url === second.url())).toBe(true);
    await config(f.options, undefined, false);
    await config(f.options);
    expect(await journal(f.options)).toEqual(raw);
    await evidence(info, 'seeded-journal-evidence', {
      kind,
      committed,
      readiness: 'blocked',
      record: raw,
      preserved: await journal(f.options),
      before,
      after,
      chromium: f.context.browser()!.version()
    });
  }));
}

for (const phase of ['placed', 'removed', 'settled-activate', 'settled-focus']) {
  test(`seeded production settled ${phase} abandons without replay then fresh closure works`, async ({}, info) => trial(false, async (f) => {
    const s = await scenario(f);
    await config(f.options);
    await seed(f.options, s.winnerId, s.oldId, phase);
    const worker = await stop(f);
    // A distinct ordinary link wakes recovery without introducing another old-target replacement.
    const wake = await f.context.newPage();
    await wake.goto(origin + '/wake?to=/wake-target');
    await wake.getByRole('link').click();
    await worker.restarted(info);
    await expect.poll(() => journal(f.options)).toBeUndefined();
    expect((await tabs(f.options)).some(t => t.id === s.oldId)).toBe(true);
    await config(f.options, undefined, false);
    const fresh = await scenario(f, '/fresh-target');
    await config(f.options);
    await fresh.winner.getByRole('link').click();
    await expect.poll(async () => (await tabs(f.options)).some(t => t.id === fresh.oldId)).toBe(false);
    expect((await tabs(f.options)).some(t => t.id === s.oldId)).toBe(true);
  }));
}

async function arm(options: Page, at: string, fault?: string, presentation = false, foreground?: Foreground) {
  const token = crypto.randomUUID();
  await options.evaluate(async ({ controlKey, at, token, fault, presentation, foreground }) => {
    await chrome.storage.session.remove(['chromeReHomeFixtureReached', 'chromeReHomeFixtureDone', 'chromeReHomeFixtureAdmission']);
    await chrome.storage.session.set({ [controlKey]: { at, token, presentation, ...(fault ? { fault } : {}), ...(foreground ? { foreground } : {}) } });
  }, { controlKey, at, token, fault, presentation, foreground });
  return token;
}

async function reached(options: Page, token: string) {
  let state: { reached?: {token: string}; admission?: Admission } = {};
  await expect.poll(async () => {
    state = await options.evaluate(async () => {
      const stored = await chrome.storage.session.get(['chromeReHomeFixtureReached', 'chromeReHomeFixtureAdmission']);
      return {reached: stored.chromeReHomeFixtureReached, admission: stored.chromeReHomeFixtureAdmission} as {reached?: {token:string}; admission?: Admission};
    });
    return state.reached?.token === token || state.admission?.token === token && state.admission.mismatch;
  }).toBe(true);
  // Throw outside expect.poll: a mismatch is terminal, never a retried assertion.
  expect(gateOutcome(token, state.reached, state.admission)).toBe(true);
}

async function foregroundExpectation(f: Trial, tabId: number, windowId: number): Promise<Foreground> {
  const previousDocumentId = await f.options.evaluate(async tabId =>
    (await chrome.webNavigation.getFrame({tabId, frameId:0}))!.documentId, tabId);
  return {tabId, windowId, previousDocumentId, url: origin + '/target'};
}

async function release(options: Page) {
  await options.evaluate(async (key) => {
    const c = (await chrome.storage.session.get(key))[key] as {
      at: string;
      token: string;
    };
    await chrome.storage.session.set({ [key]: { ...c, release: true } });
  }, controlKey);
}

async function done(options: Page) {
  await expect.poll(() => options.evaluate(async () => (await chrome.storage.session.get('chromeReHomeFixtureDone')).chromeReHomeFixtureDone)).toBeTruthy();
}

async function phaseScenario(f: Trial, title?: string) {
  const s = await scenario(f);
  const passive = await f.context.newPage();
  await passive.goto(origin + '/target');
  const duplicateIds = (await tabs(f.options)).filter(t => t.url === origin + '/target').map(t => t.id!);
  await f.options.evaluate(async ({ winnerId, oldId }) => {
    const source = await chrome.windows.create({ tabId: winnerId, focused: false });
    await chrome.tabs.group({ tabIds: [winnerId], createProperties: { windowId: source!.id! } });
    const group = await chrome.tabs.group({
      tabIds: [oldId],
      createProperties: { windowId: (await chrome.tabs.get(oldId)).windowId }
    });
    await chrome.tabGroups.update(group, { title: 'Inherited' });
  }, { winnerId: s.winnerId, oldId: s.oldId });
  const state = await tabs(f.options);
  expect(state.find(t => t.id === s.winnerId)!.windowId).not.toBe(state.find(t => t.id === s.oldId)!.windowId);
  // Group/title phases require a lone winner now: duplicates inherit their live location.
  const retainedIds = duplicateIds;
  if (title !== undefined) {
    await s.older.goto(origin + '/unrelated-older');
    await passive.goto(origin + '/unrelated-passive');
  }
  await config(f.options, title);
  return { ...s, passive, duplicateIds: title === undefined ? duplicateIds : [], retainedIds };
}
// Every entry below stops a real worker after an actual durable journal write in the fixture.
const phases = [
  'prepared',
  'pending:ungroup:1',
  'settled:ungroup:1',
  'verified:ungroup:1',
  'pending:move:2',
  'settled:move:2',
  'verified:move:2',
  'pending:group:3',
  'settled:group:3',
  'verified:group:3',
  'placed',
  'pending:remove:4',
  'closure:native-fulfilled',
  'settled:remove:4',
  'verified:remove:4',
  'terminal'
];

for (const phase of phases) {
  test(`actual phase fixture worker termination after ${phase} never replays`, async ({}, info) => trial(true, async (f) => {
    const s = await phaseScenario(f);
    const token = await arm(f.options, phase);
    await s.winner.getByRole('link').click();
    await reached(f.options, token);
    const raw = await journal(f.options) as ReplacementJournal;
    const survivors = (await tabs(f.options)).filter(t => s.duplicateIds.includes(t.id!)).map(t => t.id!);
    const worker = await stop(f);
    // Disable the fixture gate only; public configuration stays enabled for recovery admission.
    await f.options.evaluate(key => chrome.storage.session.remove(key), controlKey);
    const wake = await f.context.newPage();
    await wake.goto(origin + '/wake?to=/new-wake');
    await wake.getByRole('link').click();
    await worker.restarted(info, {page: wake, url: origin + '/new-wake'});
    if (raw.pending) {
      expect(await journal(f.options)).toEqual(raw);
    } else
      await expect.poll(() => journal(f.options)).toBeUndefined();
    expect((await tabs(f.options)).filter(t => s.duplicateIds.includes(t.id!)).map(t => t.id!)).toEqual(survivors);
    await evidence(info, 'phase-evidence', {
      phase,
      record: raw,
      survivors,
      after: await tabs(f.options),
      chromium: f.context.browser()!.version(),
      nativeOutstanding: false,
      nativeRemoveIssued: phase === 'closure:native-fulfilled',
      pendingMeaning: phase === 'closure:native-fulfilled'
        ? 'native remove already fulfilled; wrapper promise held before settlement checkpoint'
        : 'durable-write gate; not native-in-flight proof'
    });
  }));
}

for (const phase of [
  'pending:group:2',
  'settled:group:2',
  'verified:group:2',
  'pending:title:3',
  'settled:title:3',
  'verified:title:3'
]) {
  test(`actual configured phase fixture termination after ${phase}`, async ({}, info) => trial(true, async (f) => {
    const s = await phaseScenario(f, 'Work');
    const token = await arm(f.options, phase);
    await s.winner.getByRole('link').click();
    await reached(f.options, token);
    const raw = await journal(f.options) as ReplacementJournal;
    const worker = await stop(f);
    await f.options.evaluate(key => chrome.storage.session.remove(key), controlKey);
    const wake = await f.context.newPage();
    await wake.goto(origin + '/wake?to=/wake-target');
    await wake.getByRole('link').click();
    await worker.restarted(info, {page: wake, url: origin + '/wake-target'});
    if (raw.pending) {
      expect(await journal(f.options)).toEqual(raw);
    } else
      await expect.poll(() => journal(f.options)).toBeUndefined();
    expect((await tabs(f.options)).filter(t => s.retainedIds.includes(t.id!))).toHaveLength(2);
    await evidence(info, 'phase-evidence', {
      phase,
      record: raw,
      after: await tabs(f.options),
      chromium: f.context.browser()!.version(),
      nativeOutstanding: false
    });
  }));
}

for (const at of [
  'placed',
  'pending:remove:4',
  'closure:document',
  'closure:snapshot',
  'closure:native-fulfilled',
  'verified:remove:4'
]) {
  for (const change of ['navigate', 'reload', 'disable', 'remove-other', 'competing']) {
    test(`controlled fixture ${change} during ${at} stops subsequent closure`, async () => trial(true, async (f) => {
      const s = await phaseScenario(f);
      const token = await arm(f.options, at);
      await s.winner.getByRole('link').click();
      await reached(f.options, token);
      const before = (await tabs(f.options)).filter(t => s.duplicateIds.includes(t.id!)).map(t => t.id!);
      const passiveId = before.find(id => id !== s.oldId) ?? before[0]!;
      const passive = f.context.pages().find(p => p === s.passive)!;
      if (change === 'navigate')
        await passive.goto(origin + '/changed');
      else if (change === 'reload')
        await passive.reload();
      else if (change === 'disable')
        await config(f.options, undefined, false);
      else if (change === 'remove-other')
        await f.options.evaluate(id => chrome.tabs.remove(id), passiveId);
      else {
        const competing = await f.context.newPage();
        await competing.goto(origin + '/competing?to=/target');
        await competing.getByRole('link').click();
      }
      // Disable after event delivery prevents a newly queued competing replacement from becoming independent work.
      if (change === 'competing')
        await config(f.options, undefined, false);
      await release(f.options);
      await done(f.options);
      const survivors = (await tabs(f.options)).filter(t => s.duplicateIds.includes(t.id!)).map(t => t.id!);
      expect(survivors).toEqual(before.filter(id => change !== 'remove-other' || id !== passiveId));
    }));
  }
}

for (const fault of ['remove-reject', 'settled-write']) {
  test(`controlled fixture simulated ${fault} stops survivors`, async () => trial(true, async (f) => {
    const s = await phaseScenario(f);
    await arm(f.options, 'never', fault);
    await s.winner.getByRole('link').click();
    await done(f.options);
    expect((await tabs(f.options)).filter(t => s.retainedIds.includes(t.id!))).toHaveLength(2);
    if (fault === 'settled-write')
      expect((await journal(f.options) as ReplacementJournal).pending).not.toBeNull();
  }));
}

for (const phase of ['pending:move:4', 'settled:move:4', 'verified:move:4']) {
  test(`actual final-reorder fixture termination after ${phase}`, async ({}, info) => trial(true, async (f) => {
    const s = await phaseScenario(f);
    await config(f.options, undefined, false);
    const member = await f.context.newPage();
    await member.goto(origin + '/unrelated-member');
    const memberId = (await tabs(f.options)).find(t => t.url === member.url())!.id!;
    await f.options.evaluate(async ({ memberId, oldId }) => {
      await chrome.tabs.group({ tabIds: [memberId], groupId: (await chrome.tabs.get(oldId)).groupId });
    }, { memberId, oldId: s.oldId });
    await config(f.options);
    const token = await arm(f.options, phase);
    await s.winner.getByRole('link').click();
    await reached(f.options, token);
    const raw = await journal(f.options) as ReplacementJournal;
    const worker = await stop(f);
    await f.options.evaluate(key => chrome.storage.session.remove(key), controlKey);
    const wake = await f.context.newPage();
    await wake.goto(origin + '/wake?to=/wake-target');
    await wake.getByRole('link').click();
    await worker.restarted(info, {page: wake, url: origin + '/wake-target'});
    if (raw.pending) {
      expect(await journal(f.options)).toEqual(raw);
    } else
      await expect.poll(() => journal(f.options)).toBeUndefined();
    expect((await tabs(f.options)).filter(t => s.retainedIds.includes(t.id!))).toHaveLength(2);
    expect((await tabs(f.options)).some(t => t.id === memberId)).toBe(true);
    await evidence(info, 'phase-evidence', {
      phase,
      record: raw,
      after: await tabs(f.options),
      chromium: f.context.browser()!.version(),
      nativeOutstanding: false
    });
  }));
}

for(const phase of ['pending:activate:4','settled:activate:4','verified:activate:4','presentation:native-fulfilled:activate',
  'pending:focus:5','settled:focus:5','verified:focus:5','presentation:native-fulfilled:focus']){
  test(`native foreground phase worker termination after ${phase} never replays presentation or removal`, { tag: '@native-macos' },async({},info)=>{

    await trial(true,async f=>{
      const s=await phaseScenario(f);
      const setup=await f.options.evaluate(async({winnerId,origin})=>{
        const source=(await chrome.tabs.get(winnerId)).windowId;
        const spare=await chrome.tabs.create({windowId:source,url:origin+'/source-spare',active:false});
        await chrome.tabs.update(winnerId,{active:true});await chrome.windows.update(source,{focused:true});return {source,spare:spare.id!};
      },{winnerId:s.winnerId,origin});
      await expect.poll(async()=>(await tabs(f.options)).find(t=>t.id===setup.spare)?.status).toBe('complete');
      const token=await arm(f.options,phase,undefined,true,await foregroundExpectation(f,s.winnerId,setup.source));
      const beforeTrigger = await f.options.evaluate(async()=>({windows:await chrome.windows.getAll({populate:true,windowTypes:['normal']}),journal:(await chrome.storage.session.get('chromeReHomeReplacementJournal')).chromeReHomeReplacementJournal}));
      await evidence(info,'foreground-preconditions',{setup,winnerId:s.winnerId,state:beforeTrigger});
      expect(beforeTrigger.windows.filter(w=>w.focused).map(w=>w.id)).toEqual([setup.source]);
      expect(beforeTrigger.windows.find(w=>w.id===setup.source)?.tabs?.filter(t=>t.active).map(t=>t.id)).toEqual([s.winnerId]);
      const osBeforeTrigger = await ownedBrowserFocus(f.context);
      await evidence(info,'foreground-os-before-trigger',osBeforeTrigger);
      await s.winner.getByRole('link').click();
      try { await reached(f.options,token); }
      catch (error) {
        await evidence(info,'foreground-gate-failure',{phase,osBeforeTrigger,osAtFailure:await ownedBrowserFocus(f.context),observations:await f.worker.evaluate(()=>Reflect.get(globalThis,'__presentationObservations')),state:await f.options.evaluate(async()=>({windows:await chrome.windows.getAll({populate:true,windowTypes:['normal']}),storage:await chrome.storage.session.get(null)}))});
        throw error;
      }
      const raw=await journal(f.options) as ReplacementJournal;expect(raw.version).toBe(2);
      const before=await tabs(f.options);expect(before.filter(t=>s.duplicateIds.includes(t.id!))).toHaveLength(2);
      const admissionObservations=await f.worker.evaluate(()=>Reflect.get(globalThis,'__presentationObservations'));
      const stopped=await stop(f);await f.options.evaluate(key=>chrome.storage.session.remove(key),controlKey);
      const wake=await f.context.newPage();await wake.goto(origin+'/wake?to=/unique-wake');await wake.getByRole('link').click();await stopped.restarted(info,{page:wake,url:origin+'/unique-wake'});
      if(raw.pending){expect(await journal(f.options)).toEqual(raw);}
      else await expect.poll(()=>journal(f.options)).toBeUndefined();
      expect((await tabs(f.options)).filter(t=>s.duplicateIds.includes(t.id!))).toHaveLength(2);
      await evidence(info,'foreground-phase',{phase,record:raw,version:f.context.browser()!.version(),before,after:await tabs(f.options),nativeOutstanding:false,
        admission:await f.options.evaluate(async()=> (await chrome.storage.session.get('chromeReHomeFixtureAdmission')).chromeReHomeFixtureAdmission),
        observations:admissionObservations,
        gateMeaning:phase.startsWith('presentation:')?'native already fulfilled, wrapper held before settlement':'durable write gate; not proof of interruption inside Chrome API'});
    },true);
  });
}


for (const mode of ['foreground', 'background', 'changed-url'] as const) {
  test(`native history during corrective move preserves ${mode === 'changed-url' ? 'changed-URL cancellation' : mode + ' intent'}`, { tag: '@native-macos' }, async ({}, info) => {

    await trial(true, async f => {
      const setup = await f.options.evaluate(async origin => {
        const source = await chrome.windows.create({ url: [origin + '/before', origin + '/source-spare'], focused: true });
        const destination = await chrome.windows.create({ url: Array.from({ length: 7 }, (_, i) => origin + (i === 3 ? '/target' : '/member-' + i)), focused: false });
        const src = await chrome.tabs.query({ windowId: source!.id });
        const dst = await chrome.tabs.query({ windowId: destination!.id });
        const group = await chrome.tabs.group({ tabIds: [dst[2]!.id!, dst[3]!.id!, dst[4]!.id!], createProperties: { windowId: destination!.id! } });
        await chrome.tabGroups.update(group, { title: 'Target' });
        await chrome.tabs.update(dst[6]!.id!, { active: true });
        await chrome.tabs.update(src[0]!.id!, { active: true });
        await chrome.windows.update(source!.id!, { focused: true });
        return { source: source!.id!, destination: destination!.id!, before: src[0]!.id!, old: dst[3]!.id!, destinationActive: dst[6]!.id!, group };
      }, origin);
      await expect.poll(async () => (await tabs(f.options)).every(t => t.status === 'complete')).toBe(true);
      const before = f.context.pages().find(p => p.url() === origin + '/before')!;
      await f.options.evaluate(async origin => chrome.storage.local.set({ chromeReHomeConfig: {
        schemaVersion: 4, enabled: true, groupingRules: [{ enabled: true, pattern: origin + '/target', group: 'Target' }], duplicateRules: []
      } }), origin);
      await expect(f.options.getByRole('status')).toContainText('are on');
      const token = await arm(f.options, 'placement:native-fulfilled:move:2', undefined, true,
        mode === 'background' ? undefined : await foregroundExpectation(f, setup.before, setup.source));
      const initial = await f.options.evaluate(async () => chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }));
      expect(initial.filter(w => w.focused).map(w => w.id)).toEqual([setup.source]);
      expect(initial.find(w => w.id === setup.source)?.tabs?.filter(t => t.active).map(t => t.id)).toEqual([setup.before]);
      const osBeforeTrigger = await ownedBrowserFocus(f.context);
      await evidence(info,'history-os-before-trigger',osBeforeTrigger);
      const opened = mode === 'background' ? f.context.waitForEvent('page') : undefined;
      await before.getByRole('link').click(mode === 'background' ? { modifiers: ['Meta'] } : {});
      const incoming = opened ? await opened : before;
      try { await reached(f.options, token); }
      catch (error) {
        await evidence(info,'history-gate-failure',{mode,osBeforeTrigger,osAtFailure:await ownedBrowserFocus(f.context),
          observations:await f.worker.evaluate(()=>Reflect.get(globalThis,'__presentationObservations')),
          storage:await f.options.evaluate(()=>chrome.storage.session.get(null))});
        throw error;
      }
      const winner = (await tabs(f.options)).find(t => t.url === origin + '/target' && t.id !== setup.old)!;
      await f.worker.evaluate(tabId => {
        chrome.webNavigation.onHistoryStateUpdated.addListener(details => {
          if (details.tabId === tabId) Reflect.set(globalThis, '__historyDuringMove', {
            tabId: details.tabId, lifecycle: details.documentLifecycle, transition: details.transitionType, qualifiers: details.transitionQualifiers
          });
        });
      }, winner.id!);
      await incoming.evaluate(changed => history.replaceState({}, '', changed ? '/changed' : location.href), mode === 'changed-url');
      await expect.poll(() => f.worker.evaluate(() => Reflect.get(globalThis, '__historyDuringMove'))).toMatchObject({ tabId: winner.id, lifecycle: 'active', transition: 'link', qualifiers: [] });
      await release(f.options);
      await expect.poll(() => f.options.evaluate(async () => (await chrome.storage.session.get('chromeReHomeFixtureDone')).chromeReHomeFixtureDone)).toBeTruthy();
      const observations = await f.worker.evaluate(() => Reflect.get(globalThis, '__presentationObservations')) as { journal?: ReplacementJournal }[];
      const final = await f.options.evaluate(async () => ({ tabs: await chrome.tabs.query({ windowType: 'normal' }), windows: await chrome.windows.getAll({ windowTypes: ['normal'] }) }));
      await evidence(info, 'history-corrective-move', { mode, version: f.context.browser()!.version(), setup, winnerId: winner.id, observations, final,
        nativeOutstanding: false, gateMeaning: 'native corrective move fulfilled; test wrapper held before settlement while real history event is delivered' });
      const presented = observations.flatMap(o => o.journal?.pending ? [o.journal.pending.kind] : []).filter(kind => kind === 'activate' || kind === 'focus');
      if (mode === 'changed-url') {
        expect(final.tabs.some(t => t.id === setup.old)).toBe(true);
        expect(observations.some(o => o.journal?.terminal === 'abandoned' && o.journal.sequence === 3)).toBe(true);
        expect(presented).toEqual([]);
      } else {
        expect(final.tabs.some(t => t.id === setup.old)).toBe(false);
        expect(final.tabs.find(t => t.id === winner.id)).toMatchObject({ windowId: setup.destination, groupId: setup.group, active: mode === 'foreground' });
        expect(presented).toEqual(mode === 'foreground' ? ['activate', 'focus'] : []);
      }
      expect(final.windows.filter(w => w.focused).map(w => w.id)).toEqual([mode === 'foreground' ? setup.destination : setup.source]);
      if (mode === 'background') expect(final.tabs.filter(t => t.active && [setup.source, setup.destination].includes(t.windowId)).map(t => t.id).sort()).toEqual([setup.before, setup.destinationActive].sort());
    }, true);
  });
}

// Copied-worker companion to the untouched-dist pinned state observation. The
// only synchronization writes release a fixture gate; none navigate or revoke work.
test('instrumented pinned incoming awaits held handler completion and retains exact order groups and older survivors', async ({}, info) => trial(true, async f => {
  const anchor = await f.context.newPage(); await anchor.goto(origin + '/anchor-before');
  const anchorId = (await tabs(f.options)).find(t => t.url === anchor.url())!.id!;
  await anchor.goto(origin + '/target');
  const older = await f.context.newPage(); await older.goto(origin + '/older-before');
  const olderId = (await tabs(f.options)).find(t => t.url === older.url())!.id!;
  await older.goto(origin + '/target');
  const manual = await f.options.evaluate(async ids => {
    const group = await chrome.tabs.group({ tabIds: [ids[0]!, ids[1]!] });
    await chrome.tabGroups.update(group, { title: 'Manual' }); return group;
  }, [anchorId, olderId]);
  const winner = await f.context.newPage(); await winner.goto(origin + '/before');
  const winnerId = (await tabs(f.options)).find(t => t.url === winner.url())!.id!;
  await f.options.evaluate(id => chrome.tabs.update(id, { pinned: true, active: true }), winnerId);
  const spare = await f.context.newPage(); await spare.goto(origin + '/unrelated');
  const before = await tabs(f.options);
  await config(f.options, 'Configured');
  const realm = (await f.worker.evaluate(() => Reflect.get(globalThis, '__recoveryCompletion') as Completion)).realm;
  const token = await arm(f.options, 'placement:snapshot');
  await f.options.evaluate(async ({ controlKey, winnerId, url }) => {
    const control = (await chrome.storage.session.get(controlKey))[controlKey] as { at: string; token: string };
    await chrome.storage.session.set({ [controlKey]: { ...control, navigation: { tabId: winnerId, url } } });
  }, { controlKey, winnerId, url: origin + '/target' });
  await winner.getByRole('link').click(); await winner.waitForURL(origin + '/target');
  await reached(f.options, token);
  const identity = await f.options.evaluate(async tabId => {
    const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
    return { tabId, url: frame!.url, documentId: frame!.documentId, kind: 'committed' };
  }, winnerId);
  const held = await f.options.evaluate(async () => (await chrome.storage.session.get('chromeReHomeFixtureReached')).chromeReHomeFixtureReached as { incoming: { tabId: number; url: string; documentId?: string; kind: string } });
  expect(held.incoming).toMatchObject(identity);
  const pending = await f.worker.evaluate(() => Reflect.get(globalThis, '__recoveryCompletion') as Completion);
  expect(pending.realm).toBe(realm); expect(pending.initialized).toBe(true);
  expect(sameRealmHandled(realm, identity, pending)).toBe(false);
  await evidence(info, 'pinned-handler-held', { realm, identity, held, pending });
  await release(f.options);
  let completion: Completion = pending;
  await expect.poll(async () => {
    completion = await f.worker.evaluate(() => Reflect.get(globalThis, '__recoveryCompletion') as Completion);
    return sameRealmHandled(realm, identity, completion);
  }).toBe(true);
  const after = await tabs(f.options);
  const observations = await f.worker.evaluate(() => Reflect.get(globalThis, '__presentationObservations'));
  // Save even the failing negative-control state before the exact assertions.
  await evidence(info, 'pinned-handler-completed', { evidenceClass: 'copied-worker handler acknowledgment', chromium: f.context.browser()!.version(), realm, identity, completion, winnerId, anchorId, olderId, manual, before, after, observations });
  expect(after.map(t => t.id)).toEqual(before.map(t => t.id));
  expect(after.find(t => t.id === winnerId)).toMatchObject({ pinned: true, groupId: -1, index: 0, url: origin + '/target', windowId: before.find(t => t.id === winnerId)!.windowId });
  const retainedState = (state: chrome.tabs.Tab[]) => state.filter(t => t.id !== winnerId)
    .map(t => ({ id: t.id, index: t.index, groupId: t.groupId, windowId: t.windowId, url: t.url, pinned: t.pinned }));
  expect(retainedState(after)).toEqual(retainedState(before));
  expect(after.filter(t => t.url === origin + '/target').map(t => t.id)).toEqual([winnerId, anchorId, olderId]);
  expect(after.filter(t => t.groupId === manual).map(t => t.id)).toEqual([anchorId, olderId]);
}));
