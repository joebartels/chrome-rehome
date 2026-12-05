import { tabControlsReady } from '../controls/protocol';
import type { createPopupController, PopupState } from './controller';

export function createPopupView(state: PopupState) {
  const phase = state.status?.phase ?? (state.connection === 'unavailable' ? 'unavailable' : 'checking');
  const pauseDisabled = state.busy || !state.status;
  const ready = tabControlsReady(phase);
  const copy = {
    checking: ['Checking processing status', 'Readiness is being checked. Saved settings alone do not confirm processing.'],
    active: ['Active', 'Enabled features apply to future eligible navigation.'],
    idle: ['Both features are off', 'Turn on auto-grouping or tab de-duplication to process future navigations.'],
    paused: ['Paused', 'Automatic grouping and duplicate closure are paused. Resume applies only to future eligible navigation.'],
    unavailable: ['Processing unavailable', state.status
      ? 'Configuration or protection readiness could not be verified. Explicit Pause may safely verify a paused configuration. Refresh only reads current status.'
      : 'Could not connect to processing status. Refresh to reconnect.'],
    blocked: ['Recovery blocked', 'An interrupted operation prevents processing. Pause cannot clear recovery. Chrome restart may reconcile settled work; uncertain operations stay blocked.'],
  }[phase]!;
  const automatic = [state.target?.pinned ? 'Pinned tab exclusion applies.' : '', state.target?.audible ? 'Audio exclusion applies while this tab is audible.' : ''].filter(Boolean).join(' ');
  return {
    phase,
    ready,
    heading: state.busy ? 'Applying change…' : copy[0]!,
    description: state.busy ? 'Verifying the requested change. Already issued browser actions may finish.' : copy[1]!,
    message: state.message,
    pauseDisabled,
    processingDisabled: state.busy || !ready,
    protectionDisabled: state.busy || !ready || !state.target,
    skipGrouping: !!state.target?.protected && state.target.only !== 'allowDuplicates',
    allowDuplicates: !!state.target?.protected && state.target.only !== 'skipGrouping',
    targetMessage: state.target ? automatic
      : state.targetChecking ? 'Checking the selected tab…' : 'Tab protection is unavailable on this page.',
    severity: phase === 'unavailable' || phase === 'blocked' ? 'error' : 'info',
  };
}
type Elements = {
  tabTitle: HTMLElement; heading: HTMLElement; description: HTMLElement; message: HTMLElement; targetMessage: HTMLElement;
  processing: HTMLButtonElement; groupingEnabled: HTMLButtonElement; deduplicationEnabled: HTMLButtonElement; pause: HTMLButtonElement; skipGrouping: HTMLInputElement; allowDuplicates: HTMLInputElement;
  refresh: HTMLButtonElement; settings: HTMLButtonElement;
};
type Controller = Pick<ReturnType<typeof createPopupController>, 'subscribe'|'setFeature'|'setEnabled'|'protect'|'refresh'|'openSettings'|'dispose'>;
export function mountPopup(elements: Elements, controller: Controller) {
  const detach = controller.subscribe(state => {
    const view = createPopupView(state);
    elements.tabTitle.textContent = state.target ? state.targetTitle ?? '' : '';
    elements.tabTitle.hidden = !elements.tabTitle.textContent;
    elements.tabTitle.title = elements.tabTitle.textContent;
    elements.heading.textContent = view.heading;
    elements.heading.dataset.phase = state.busy ? 'checking' : view.phase;
    elements.description.textContent = view.description;
    elements.description.hidden = view.phase !== 'idle' && view.severity !== 'error';
    elements.message.textContent = view.message;
    elements.message.dataset.severity = view.severity;
    elements.targetMessage.textContent = view.targetMessage;
    elements.pause.disabled = view.pauseDisabled;
    elements.pause.hidden = view.ready || !state.status || state.busy;
    elements.processing.disabled = view.processingDisabled;
    elements.processing.setAttribute('aria-checked', String(state.status?.savedEnabled === true));
    for (const feature of ['groupingEnabled', 'deduplicationEnabled'] as const) {
      elements[feature].disabled = state.busy || !view.ready || !state.status?.features;
      elements[feature].setAttribute('aria-checked', String(state.status?.features?.[feature] === true));
    }
    for (const feature of ['skipGrouping', 'allowDuplicates'] as const) {
      elements[feature].disabled = view.protectionDisabled;
      elements[feature].checked = view[feature];
      elements[feature].setAttribute('aria-busy', String(state.targetChecking || state.busy));
    }
  });
  const bindings: [HTMLElement, string, () => void][] = [
    [elements.pause, 'click', () => { void controller.setEnabled(false); }],
    [elements.processing, 'click', () => { void controller.setEnabled(elements.processing.getAttribute('aria-checked') !== 'true'); }],
    ...(['groupingEnabled', 'deduplicationEnabled'] as const).map((feature): [HTMLElement, string, () => void] =>
      [elements[feature], 'click', () => { void controller.setFeature(feature, elements[feature].getAttribute('aria-checked') !== 'true'); }]),
    [elements.skipGrouping, 'change', () => { void controller.protect(elements.skipGrouping.checked, 'skipGrouping'); }],
    [elements.allowDuplicates, 'change', () => { void controller.protect(elements.allowDuplicates.checked, 'allowDuplicates'); }],
    [elements.refresh, 'click', () => { void controller.refresh(); }],
    [elements.settings, 'click', () => { void controller.openSettings(); }],
  ];
  for (const [element, name, listener] of bindings) element.addEventListener(name, listener);
  return { dispose() { detach(); for (const [element, name, listener] of bindings) element.removeEventListener(name, listener); controller.dispose(); } };
}
