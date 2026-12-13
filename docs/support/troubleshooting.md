# Troubleshooting

Start with the toolbar popup. Its processing status reflects readiness; the settings page reports the saved feature preferences.

## Nothing happens after saving rules

Confirm the row is valid and the relevant feature switch is on in Settings. Check for **Active** in the popup. Autosaving a rule leaves a paused installation paused. Turn on **Processing** from **Paused**, then open a fresh matching link. Resume does not process tabs opened while paused, and ordinary reloads are skipped.

If the popup is Active, check these common causes:

- The incoming tab is pinned or audible, or has an open-tab exception for the feature you are testing.
- The URL does not match an enabled rule. Use [Test a URL](../users/rules.md#test-a-url) to check.
- An existing duplicate supplies a different group or window. Its location takes priority over the grouping rule.
- Chrome cannot provide the document information needed to verify the operation, or a navigation or tab change interrupted the checks. Try a fresh link after the tabs settle.

Only HTTP and HTTPS pages participate in automatic grouping and duplicate replacement.

## An edit did not save

Incomplete or invalid rows stay in this settings page. Correct the highlighted field and press Enter or move to another field. If saving failed, choose **Retry** and wait for **Saved**. A conflict means another settings page changed the same row. Review the latest stored value with **Use saved value**, then make the edit again if needed. Other valid rows can still save independently.

## The popup says Processing unavailable

Choose **Refresh status** to reconnect or read the current status. Refresh does not repair settings or change activation.

If status is available but readiness could not be verified, **Pause processing** may establish a verified paused state after an ordinary storage or target failure. Startup verification failures can remain unavailable for that background worker. Check the settings page for an invalid configuration, unavailable storage, or a configuration requiring a newer extension.

Keep any unsaved rule edits before reloading the settings page. [Backup and restore](../users/rules.md#back-up-or-transfer-settings) is available when Settings can read the current configuration. If stored settings are invalid or unsupported, preserve the data and report the exact message with sanitized reproduction steps. If the message says the configuration requires a newer extension, update ChromeReHome. Do not hand-edit version fields to bypass the check.

## The popup says Recovery blocked

ChromeReHome stopped because it could not establish that an interrupted operation had settled. Pause/Resume, waiting, or restarting only the extension's background worker cannot prove that an outstanding Chrome action has finished.

Save your work, choose **Pause processing** if available, and fully quit and restart Chrome before trying again. Closing one window is not a full restart. For an unresolved native browser call, a full browser restart is the reliable user-controlled reset. Reloading or disabling the extension can clear session state without proving the call settled, so do not use that as a recovery shortcut. Never erase the recovery journal to force continuation.

After restarting, check status, protect important tabs again, and explicitly resume only when ready for a fresh trial. If processing remains blocked or unavailable, leave it paused and report the status. Recovery does not roll back tab moves or restore duplicates already closed.

## A duplicate stays open or moves somewhere unexpected

Check the **Tab de-duplication** switch and the settings rows for **Allow duplicates**. An exempt tab cannot close as a duplicate or supply the destination for another tab. Other eligible copies can still be replaced. An older audible duplicate can prevent closure while supplying a destination. Pinned tabs are excluded entirely. See [tab protection](../users/features.md#keep-a-tab).

Use two URLs in preview to check your [duplicate policy](../users/rules.md#duplicate-policies). URL differences or separate normal/incognito contexts can keep pages distinct; matching the same group rule does not make them duplicates.

Existing duplicate placement outranks group rules. For a rule-only test, use a URL with no duplicate already open. Same-title groups are reused but are not merged automatically.

## Protection is missing

Manual protection is [session-only](../users/features.md#keep-a-tab). After reloading or updating ChromeReHome, restarting Chrome, or changing incognito access, select each important tab and confirm **Skip auto-grouping** or **Allow duplicates** under **Protect this tab** in the popup. A new tab does not inherit the old tab's protection.

If **Toggle tab protection** is absent from the tab's right-click menu, use the popup. The menu needs native support from Chrome; its absence does not by itself mean automatic processing is broken.

## Recent actions are empty or undo is unavailable

Open or select a tab normally and the list can remain empty. An entry appears when ChromeReHome verifies that it moved a tab or closed a duplicate. History clears on extension or browser restart. Normal and private windows show separate lists.

Undo requires the recorded document, destination and original window or group to remain available. A reopened page loads its saved URL. After **Recovery unconfirmed**, inspect the affected tabs. ChromeReHome will not repeat an uncertain browser command.

## Report a reproducible problem

Include the extension version shown at `chrome://extensions`, Chrome version, operating system, popup status, and a short sequence of actions with expected and actual results. Reproduce with `example.com` URLs or a disposable profile when possible.

Remove private URLs, query tokens, page titles, group names, account details, and local paths from screenshots or diagnostics before posting them. Browser traces and DevTools output can contain browsing data even though extension diagnostics are limited. See [Privacy](privacy.md), the [manual checkpoints](../testing/settings-checkpoints.md), and the [testing guide](../testing/README.md).
