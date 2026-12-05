# Try the settings and tab behavior

Load the unpacked build in a disposable Chrome profile using the [getting started guide](../users/getting-started.md). Open the toolbar popup and choose **Open settings**. Use the same normal browsing context throughout these checks.

## 1. Compare URLs without moving tabs

Leave processing paused, turn on **Tab de-duplication** in Settings and enter `example.com/*` in a new policy’s **Applies to** field. Choose **De-duplicate**, expand its comparison options and check **Ignore fragment**. Expand **Test a URL** and compare `https://example.com/a#one` with `https://example.com/a#two`. They should count as duplicates. Change the second path to `/b` and they should be distinct.

In the same policy, enable **Ignore all query parameters**. Compare `example.com/search?a=1` and `example.com/search?b=2`. They should count as duplicates. Turn the option off with the ignored names list empty. The same pair should now be distinct.

Add a policy for `https://example.com/a#one` and choose **Allow duplicates**. Try the original pair again. The preview should explain that duplicates are allowed. Remove these sample policies before the cross-window check below.

## 2. Verify the two feature switches

Turn **Auto-grouping tabs** on and **Tab de-duplication** off. Add the grouping pattern `https://example.com/*` with group name `Trial`. Wait for **Saved**, then resume processing in the popup. Open the [test links page](cross-window-links.html) and click **Foreground test** twice, returning to the links page between clicks. Both copies should be open in the Trial group.

Turn **Auto-grouping tabs** off and leave the rule in place. Close the Trial tabs. Open **Foreground test** again. The new page should stay ungrouped. Turn grouping back on to confirm the saved rule is still there.

## 3. Check which duplicate survives across windows

1. Pause processing in the popup. In Settings, turn grouping off and de-duplication on. Remove any **Allow duplicates** URL policies for `example.com`. Start with all trial pages closed.
2. Open the [test links page](cross-window-links.html) separately in windows A and B. Follow **Foreground test** once in each window. Both copies must have the same URL. Put the copy in A into a group named **Protected** and the copy in B into a group named **Ordinary**.
3. Select the copy in A, open the toolbar popup and check **Allow duplicates**. In Settings, its title should appear in **Tab de-duplication** as an open tab for this session. Resume processing.
4. From the links page in A, click **Foreground test** again. The protected copy must survive in A, in **Protected**. The newly opened copy must survive in B, in **Ordinary**. The previous copy in B should close. There should be two copies total.
5. In Settings, delete the session exception for A. The tab should remain open. Click **Undo** and inspect the popup on A to confirm its exception was restored. Closing A’s protected tab should remove the session row.

## 4. Check autosave and recovery from conflicting edits

- Open Settings in two tabs. Add a grouping rule in one with only its pattern filled in. The incomplete row should stay local. Enter the group name and press Enter. After **Saved**, the other settings page should show the complete rule.
- Edit different rules in the two pages. Wait for **Saved** and reopen Settings. Both edits should survive. Delete one row and immediately click **Undo**. Check its name, enabled switch and priority.
- To force a same-row conflict, start changing an existing pattern in page A and leave it temporarily incomplete, such as `https://`. In page B, change the group name on that same saved row and wait for **Saved**. Return to A, complete its pattern and press Enter. A should retain your draft and flag the conflict. **Use saved value** should show B’s group name.
- Try an invalid pattern. The field should show an error, and the last saved rule should still appear in the other page. Correct the pattern and press Enter to save.

Run the same-row conflict scenarios with `npm test -- tests/unit/options-controller.test.ts --reporter=verbose`. For the cross-window regression against a real Chromium instance, run `npm run test:browser -- --project=portable open-tab-exceptions.spec.ts` after building the extension.

## 5. Recover a processed tab

1. In a disposable normal window, create a grouping rule for `example.com/*` named **Trial**. Turn on Processing and auto-grouping. Open **Foreground test** on the [test links page](cross-window-links.html). In **Recent actions**, check that the move shows **Ungrouped → Trial**. Choose **Undo move** and verify the tab leaves Trial.
2. Repeat the move on a fresh test tab. Manually move that tab to a different group. Its entry should now show **Undo unavailable**. Opening or selecting an unrelated tab should add no entry.
3. Turn on de-duplication. Without an allow policy for the test URL, open **Foreground test** twice. Select **Reopen tab** on the **Closed duplicate** entry. Both copies should remain open. On the reopened copy, **Allow duplicates** should be checked. Reopen the popup and confirm that the same entry reads **Reopened**.
