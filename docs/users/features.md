# Features and behavior

## Reuse your organization

For an eligible HTTP or HTTPS navigation, ChromeReHome keeps the incoming tab and its history. If an eligible duplicate is open, the incoming tab inherits that duplicate's window, group, and position. Your manual organization takes priority over a grouping rule, including an ungrouped location.

Without a duplicate, the first enabled matching grouping rule supplies a group title. ChromeReHome reuses an existing group with that exact title across windows in the same browsing context, or creates one in the incoming window. Existing groups with the same title are not automatically merged.

A foreground open selects the incoming tab and brings its destination window forward. A deliberate background open stays in the background.

## Replace duplicate tabs

With **Tab de-duplication** enabled, ChromeReHome can close older eligible duplicates one at a time after checking their documents and placement. It compares URLs conservatively unless you add a [duplicate policy](rules.md#duplicate-policies). Two pages matching the same group rule are not necessarily duplicates.

Replacement is not an all-or-nothing operation. A tab can navigate between the last check and Chrome closing it, and earlier closures remain if a later step stops. ChromeReHome has no undo or rollback for the operation. Use manual protection for pages with work you need to retain.

## Pause and resume

The popup has three switches. **Processing** pauses or resumes automatic work. **Auto-grouping tabs** and **Tab de-duplication** each control one feature and mirror their switches in Settings. You can change either while paused. Resuming uses your saved choices. **Active** means processing readiness has been checked. **Paused** means automatic processing is off.

Pause covers normal windows and incognito windows the extension can access. Already issued browser actions may finish after you pause. Resume applies to future eligible navigation, with no scan or replay of existing tabs. Ordinary page reloads are skipped; opening a fresh link is a better way to try a rule.

### Navigation does not always mean a click

Chrome's navigation information cannot prove that you deliberately opened a page. Some script-driven links and configured startup pages can qualify for automatic grouping and duplicate closure, including after the extension's background worker restarts. Skipping reloads does not guarantee that later scripts on a restored page are excluded. These navigations still have to pass the normal checks, but they do not always require a click.

Turn off **Processing** to pause automatic work, and [protect tabs](#keep-a-tab) whose contents you need to keep. The [navigation rules in source](../../src/background/navigation.ts) define which browser events qualify.

## Keep a tab

Select the tab and open **Protect this tab** in the toolbar popup. Each choice takes effect immediately.

| Choice or tab state | Behavior |
| --- | --- |
| Skip auto-grouping | Grouping rules skip this tab. Enabled de-duplication can still move it into an older duplicate's location. |
| Allow duplicates | The tab is excluded from duplicate matching. It can remain alongside an identical URL, and its location cannot pull another tab into its window or group. Grouping rules can still apply. |
| Both choices | Both features skip this tab. Other eligible copies can still be processed. |
| Pinned | Excluded from automatic placement and duplicate replacement. |
| Audible | An audible incoming tab is skipped. An older eligible audible duplicate can supply a destination, but the older copies stay open for that operation. |

Under the corresponding feature in Settings, each exception appears with the live tab title and **Open tab · This session**. Removing one exception leaves the other choice intact. Manual exceptions follow a tab through navigation, page reload and background-worker suspension. They clear when the tab closes or is replaced, or when the extension or Chrome restarts. Unsaved page edits cannot be detected automatically.

On Chrome versions that support the tab-strip menu, **Toggle tab protection** enables both exceptions for the right-clicked tab. Using it on a tab with both exceptions clears both. This also works while processing is paused. A lock badge marks a tab with either exception. The popup shows the individual choices.

## Recent actions

The popup shows the last five verified tab closures and moves in your browsing context, newest first. Entries survive worker suspension and clear on extension or browser restart. You can use them while processing is paused.

**Reopen tab** opens the closed page’s address with **Allow duplicates** already enabled for that tab. It uses the original window if available, otherwise the popup’s window. The page loads afresh. Its form contents and back history cannot be recovered from the address.

**Undo move** returns the tab to its previous window and group when its document and recorded placement still match and the original destination exists. A tab you have since moved or navigated can show **Undo unavailable**. After an interrupted recovery, **Recovery unconfirmed** means you should check your tabs before taking further action.

## Incognito

To use ChromeReHome in private windows, enable **Allow in Incognito** in its Chrome extension details. Normal and incognito tabs stay separate for duplicate comparison, placement, manual protection, and action history. Global Pause applies to both.

Changing incognito access can reload the extension and clear manual protection. Recheck important tabs afterward. See [Privacy and permissions](../support/privacy.md) for what the extension reads and stores.
