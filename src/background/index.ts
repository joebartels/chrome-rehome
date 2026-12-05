import { isProtected } from '../planning/protections';
import { historyKey, recordActions } from '../browser/action-history';
import { recoveryWindow } from '../browser/recovery-window';
import { recoverAction } from '../browser/action-recovery';
import { registerProtectionIndicator } from '../browser/protection-indicator';
import { registerTabContextMenu } from '../browser/tab-context-menu';
import { createStatusNotifier } from '../browser/control-status-hints';
import { createControlTargets, createNativeControlTargets } from '../browser/control-target';
import { createChromeProtectionStorage } from '../browser/protection-storage';
import { createProtectionRepository } from '../protections/repository';
import { createControlService } from './controls';
import { registerControlMessages } from '../browser/control-messages';
import { createChromeJournalStorage } from '../browser/journal-storage';
import { createReplacementJournal } from '../execution/journal';
import { createRecovery } from './recovery';
import { createPlacementAdapter } from '../browser/placement';
import { createPlacementConsumer } from './placement';
import { createChromeConfigStorage } from '../browser/config-storage';
import { createConfigRepository } from '../config/repository';
import { createDiagnostics } from '../diagnostics/diagnostics';
import { createCoordinator } from './coordinator';
import { createNavigationTracker } from './navigation';
import { createOperationQueue } from './operation-queue';
import { registerEvents } from './register-events';

const notifyPopupStatus = createStatusNotifier(chrome.runtime);
let tabMenu: ReturnType<typeof registerTabContextMenu> | undefined;
let protectionIndicator: ReturnType<typeof registerProtectionIndicator> | undefined;
const notifyStatus = () => { notifyPopupStatus(); tabMenu?.refresh(); protectionIndicator?.refresh(); };
const diagnostics = createDiagnostics();
const tracker = createNavigationTracker();
const port = createPlacementAdapter(chrome);
const journal = createReplacementJournal({ storage: createChromeJournalStorage(chrome), createOperationId: () => crypto.randomUUID() });
const recovery = createRecovery({ journal, port });
const config = createConfigRepository(createChromeConfigStorage(chrome));
let recoveryInitialized = false;
const controls = createControlService({ config, protections: createProtectionRepository(createChromeProtectionStorage(chrome)), targets: createControlTargets(chrome), workerId: crypto.randomUUID(),
  nativeTargets: createNativeControlTargets(chrome), whenReady: (): Promise<void> => coordinator.initialize(),
  runtime: () => !recoveryInitialized ? 'checking' : recovery.isReady() ? 'ready' : 'blocked' });
controls.subscribe(notifyStatus);
const queue = createOperationQueue();
const consume = createPlacementConsumer({ tracker, port, journal, diagnostics,
  record: (plan, result) => recordActions(chrome.storage.session, plan, result) });
const coordinator = createCoordinator({
  config,
  controls,
  tracker,
  recovery: { async initialize() { try { await recovery.initialize(); } finally { recoveryInitialized = true; notifyStatus(); } }, isReady: recovery.isReady },
  queue,
  diagnostics,
  async consume(event, context) { try { await consume(event, context); } finally { notifyStatus(); } },
});
const reportFailure = () => { diagnostics.record({ code: 'operation-failed' }); };

tabMenu = registerTabContextMenu(chrome, controls, reportFailure);
protectionIndicator = registerProtectionIndicator(chrome, controls, reportFailure);
registerControlMessages(chrome.runtime, controls, async (id, windowId, sender) => {
  const window = await recoveryWindow(chrome, sender, windowId);
  if (!window) return false;
  await coordinator.initialize();
  return queue.run(async () => {
    if (!recovery.isReady() || !controls.getProtectedTabs()) return false;
    return recoverAction(chrome, id, windowId, window.incognito, {
      allow: controls.allowReopenedDuplicate,
      isAllowed: hint => isProtected({id: hint.tabId, incognito: hint.incognito}, controls.getProtectedTabs() ?? [], 'allowDuplicates'),
    });
  });
});
registerEvents(chrome, coordinator, reportFailure);
chrome.windows.onRemoved.addListener(() => {
  void queue.run(async () => {
    if (!(await chrome.windows.getAll()).some(window => window.incognito)) {
      await chrome.storage.session.remove(historyKey(true));
    }
  }).catch(reportFailure);
});
void coordinator.initialize().catch(() => { reportFailure(); }).finally(notifyStatus);
