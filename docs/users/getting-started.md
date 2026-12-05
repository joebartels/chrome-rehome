# Get started

ChromeReHome brings newly opened pages into your existing tab organization. When a matching page is already open, the incoming tab can take its place and older duplicates can close. Try it first in a disposable Chrome profile.

## Build and load

1. Follow [Build and develop](../engineering/development.md) to install dependencies, build, and check the package. Browser requirements live in [the manifest](../../manifest.json).
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the built **dist** folder. Do not select the repository's source folder.
4. Pin ChromeReHome in the Chrome toolbar, then click its icon.

A fresh installation starts **Paused**. Recent tabs work while paused, so you can try switching tabs before enabling automatic grouping and duplicate closure.

## Try one rule

1. In the popup, choose **Open settings**. In **Auto-grouping tabs**, turn on the switch and choose **Add rule**.
2. Enter `https://example.com/*` as the pattern and `Example` as the group name. Press Enter or leave the field, then wait for **Saved**.
3. Expand **Test a URL**. Enter `https://example.com/guide`. The preview should name your rule and group.
4. For a grouping-only trial, turn **Tab de-duplication** off. In the popup, turn on **Processing** and wait for **Active**. Click a [trial link](../testing/cross-window-links.html) to open a fresh matching tab. It should join the Example group.

The preview runs locally, including while paused. See [Rules and preview](rules.md) for matching examples and the [manual checkpoints](../testing/settings-checkpoints.md) for independent feature, exception and autosave checks.

## Protect tabs you need to keep

Before enabling automation on tabs with unsaved work, select each tab and open **Protect this tab** in the popup. **Allow duplicates** exempts it from duplicate matching and closure. **Skip auto-grouping** exempts it from grouping rules. Select both to exempt it from both features. These exceptions clear when the tab closes or when the extension or browser restarts.

Turn off **Processing** whenever you want to stop automatic grouping and duplicate closure. An action already issued to Chrome may still finish. Turning it back on handles future eligible navigation; it does not sweep through tabs opened while paused.

After rebuilding, reload ChromeReHome at `chrome://extensions` and check its displayed version against [the manifest](../../manifest.json). Saved rules and activation remain, but manual protection clears. Pause before reloading if you want time to protect tabs again.

Continue with [Features and behavior](features.md), or use [Troubleshooting](../support/troubleshooting.md) if the popup does not show the status you expect.
