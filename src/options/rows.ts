import { withDefaultHttps } from './address-input';
import { subpageDirectory } from '../rules/url-pattern';
import { describePatternTarget, describePolicyTarget, policyTargetText, readPolicyTarget } from './policy-target';
import type { createOptionsController, RuleList } from './controller';
import type { DraftError, EditorDraft } from './model';

type Rule = EditorDraft[RuleList][number];
type Controller = ReturnType<typeof createOptionsController>;
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Action = 'up' | 'down' | 'delete';

export function decorateDeleteButton(button: HTMLButtonElement, label: string): void {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.7');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  button.replaceChildren(svg);
  button.className = 'delete';
  button.setAttribute('aria-label', label);
  button.title = label;
}

export function createRuleRow(list: RuleList, id: string, controller: Controller, act: (action: Action) => void) {
  const template = document.querySelector<HTMLTemplateElement>('#rule-template')!;
  const node = template.content.firstElementChild!.cloneNode(true) as HTMLFieldSetElement;
  const named = <T extends HTMLElement>(name: string) => node.querySelector<T>(`[name="${name}"]`)!;
  const grouping = list === 'groupingRules';
  const kind = grouping ? 'Grouping rule' : 'Duplicate rule';
  const enabled = named<HTMLInputElement>('enabled');
  const match = named<HTMLInputElement>('match');
  const group = named<HTMLInputElement>('group');
  const subpages = named<HTMLInputElement>('includeSubpages');
  const subpagesLabel = subpages.closest('label')!;
  const help = node.querySelector<HTMLElement>('.target-help')!;
  const summary = help.querySelector<HTMLElement>('.target-summary')!;
  const wholeSite = help.querySelector<HTMLButtonElement>('.whole-site')!;
  const action = named<HTMLSelectElement>('action');
  const options = node.querySelector<HTMLElement>('.comparison-options')!;
  const expand = node.querySelector<HTMLButtonElement>('.expand')!;
  const feedback = node.querySelector<HTMLElement>('.row-feedback')!;
  const discard = node.querySelector<HTMLButtonElement>('.discard')!;
  const error = feedback.querySelector('p')!;
  const legend = node.querySelector('legend')!;
  const up = named<HTMLButtonElement>('up'), down = named<HTMLButtonElement>('down');
  const trash = node.querySelector<HTMLButtonElement>('.delete')!;
  const labelFields = new Map<Field, string>();

  const flags = [
    ['ignoreFragment', 'ignore fragment'],
    ['ignoreTrailingSlash', 'ignore trailing slash'],
    ['ignoreAllQueryParameters', 'ignore all query parameters'],
    ['sortQueryParameters', 'ignore query parameter order'],
  ] as const;
  const names = named<HTMLTextAreaElement>('ignoredQueryNames');
  const groupFeedback = node.querySelector<HTMLElement>('.group-feedback')!;
  const namesFeedback = node.querySelector<HTMLElement>('.names-feedback')!;
  function linkFeedback(control: Field, feedback: HTMLElement) {
    feedback.id = `${list}-${id}-${control.name}-feedback`;
    control.setAttribute('aria-describedby', feedback.id);
  }
  linkFeedback(match, summary);
  linkFeedback(group, groupFeedback);
  linkFeedback(names, namesFeedback);
  options.id = `${list}-${id}-options`;
  expand.setAttribute('aria-controls', options.id);
  const commit = () => { void controller.commitRow(list, id); };
  function bind(control: Field, title: string, update: () => void, immediate: boolean) {
    labelFields.set(control, title);
    if (immediate) {
      control.addEventListener('change', () => { update(); commit(); });
      return;
    }
    let edited = false;
    control.addEventListener('input', () => { edited = true; update(); });
    function finishEdit() {
      if (!edited) return;
      edited = false;
      commit();
    }
    control.addEventListener('blur', finishEdit);
    if (control instanceof HTMLInputElement) control.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); finishEdit(); }
    });
  }
  bind(enabled, 'enabled', () => controller.editRow(list, id, row => { row.enabled = enabled.checked; }), true);
  let expanded = false;
  function editTarget(value: string) {
    if (grouping) controller.editRow('groupingRules', id, row => { row.pattern = withDefaultHttps(value); });
    else controller.editRow('duplicateRules', id, row => Object.assign(row, readPolicyTarget(value)));
  }
  match.placeholder = 'example.com/docs/*';
  bind(match, 'Applies to', () => editTarget(match.value), false);
  wholeSite.addEventListener('click', () => {
    const value = wholeSite.value;
    if (!value) return;
    match.focus();
    editTarget(value);
    commit();
  });
  if (grouping) {
    action.remove(); expand.remove(); options.remove();
    subpages.setAttribute('aria-describedby', summary.id);
    bind(subpages, 'Include subpages', () => controller.editRow('groupingRules', id, row => {
      row.includeSubpages = subpages.checked;
    }), true);
    group.placeholder = 'Group name';
    bind(group, 'group name', () => controller.editRow('groupingRules', id, row => { row.group = group.value; }), false);
  } else {
    subpagesLabel.remove();
    group.closest('label')!.remove();
    bind(action, 'action', () => controller.editRow('duplicateRules', id, row => {
      row.action = action.value === 'allow' ? 'allow' : 'deduplicate';
    }), true);
    for (const [key, label] of flags) {
      const box = named<HTMLInputElement>(key);
      bind(box, label,
        () => controller.editRow('duplicateRules', id, row => { row[key] = box.checked; }), true);
    }
    bind(names, 'ignored query parameters', () => controller.editRow('duplicateRules', id, row => { row.ignoredQueryNames = names.value; }), false);
    expand.addEventListener('click', () => { expanded = !expanded; showOptions(); });
  }
  function showOptions() {
    options.hidden = expand.hidden || !expanded;
    expand.setAttribute('aria-expanded', String(!options.hidden));
  }
  decorateDeleteButton(trash, 'Delete rule');
  for (const [button, operation] of [[up, 'up'], [down, 'down'], [trash, 'delete']] as const) {
    button.addEventListener('click', () => act(operation));
  }
  discard.addEventListener('click', () => controller.discardRow(list, id));

  return {
    node, focus(action?: Action) {
      (action && !up.disabled && action === 'up' ? up : action && !down.disabled ? down : action && !up.disabled ? up : match).focus();
    },
    update(rule: Rule, index: number, count: number, errors: readonly DraftError[], conflict: boolean) {
      const prefix = `${kind} ${index + 1}`;
      legend.textContent = prefix;
      enabled.checked = rule.enabled;
      for (const [control, title] of labelFields) {
        control.setAttribute('aria-label', `${prefix} ${title}`);
        control.title = `${prefix} ${title}`;
      }
      const sync = (field: Field, value: string) => { if (field.value !== value) field.value = value; };
      const savedText = 'pattern' in rule ? rule.pattern : policyTargetText(rule);
      // Keep the user's spelling and caret while the draft or autosave renders.
      if (withDefaultHttps(match.value) !== savedText) sync(match, savedText);
      const description = 'pattern' in rule ? describePatternTarget(rule.pattern) : describePolicyTarget(rule);
      if ('pattern' in rule) {
        const directory = description.summary && subpageDirectory(rule.pattern);
        subpagesLabel.hidden = !directory;
        subpages.checked = !!directory && rule.includeSubpages === true;
        if (directory) description.summary = subpages.checked ? 'This page and pages under ' + directory : 'This page only';
      }
      function renderFeedback(control: Field, line: HTMLElement, field: DraftError['field'], status = '') {
        const issue = errors.find(error => error.field === field);
        line.textContent = issue?.message ?? status;
        line.classList.toggle('error', !!issue);
        control.setAttribute('aria-invalid', String(!!issue));
        return !!issue;
      }
      const invalidMatch = renderFeedback(match, summary, grouping ? 'pattern' : 'match', description.summary);
      wholeSite.value = description.wholeSite ?? '';
      wholeSite.hidden = invalidMatch || !description.wholeSite;
      if ('pattern' in rule) {
        sync(group, rule.group);
        renderFeedback(group, groupFeedback, 'group');
      } else {
        sync(action, rule.action ?? 'deduplicate');
        expand.hidden = !description.summary || rule.scope === 'url' || action.value === 'allow';
        for (const [key] of flags) named<HTMLInputElement>(key).checked = rule[key] === true;
        names.disabled = rule.ignoreAllQueryParameters === true;
        named<HTMLInputElement>('sortQueryParameters').disabled = names.disabled;
        sync(names, rule.ignoredQueryNames);
        const invalidNames = renderFeedback(names, namesFeedback, 'ignoreQueryParameters', 'One name per line.');
        named<HTMLInputElement>('ignoreAllQueryParameters').disabled = invalidNames && !rule.ignoreAllQueryParameters;
        if (invalidNames) {
          expand.hidden = false;
          expanded = true;
        }
        expand.setAttribute('aria-label', `Comparison options for ${prefix.toLowerCase()}`);
        showOptions();
      }
      for (const [button, label] of [[up, `Move ${prefix.toLowerCase()} up`], [down, `Move ${prefix.toLowerCase()} down`], [trash, `Delete ${prefix.toLowerCase()}`]] as const) {
        button.setAttribute('aria-label', label); button.title = label;
      }
      up.disabled = index === 0;
      down.disabled = index === count - 1;
      error.textContent = errors.filter(issue => !issue.field).map(issue => issue.message).join(' ');
      discard.hidden = !conflict;
      feedback.hidden = !error.textContent && !conflict;
    },
  };
}
