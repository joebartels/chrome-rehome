# Rules and preview

Choose **Open settings** in the toolbar popup. **Auto-grouping tabs** and **Tab de-duplication** each have their own switch. Both sections can be edited while processing is paused. Turning on **Processing** in the popup applies the saved choices to future eligible navigations.

In either **Applies to** field and in **Test a URL**, you can omit `https://`. For example, `example.com/docs` saves as `https://example.com/docs`. An explicit `http://` targets HTTP. Use `*://` in a pattern to cover both HTTP and HTTPS.

## Editing and autosave

Switches, menu selections and row actions save immediately. For text fields, press Enter or leave the field to commit a valid row. In the multiline parameter list, Enter starts another line and leaving the field commits the list. The editor confirms successful edits with **Saved**.

An incomplete new rule stays local to its settings page. When an existing rule is invalid, the last successfully saved version still applies. Correct the marked fields and commit the row. If a write fails, keep the page open and use **Retry**. If another editor changed the same rule, review the conflict and use **Use saved value** to adopt the stored row. Edits on independent rows can save separately.

The trash button removes the rule, policy or session exception represented by its row. The browser tab stays open. **Undo** briefly restores the removed entry. See the [manual checkpoints](../testing/settings-checkpoints.md) for examples.

## Back up or transfer settings

In **Settings → Backup and restore**, choose **Export JSON** to download `chromerehome-config.json`. The file contains your saved rules in priority order, duplicate policies, and feature switches. Finish any edits you want to include. Tab history, session exceptions, and preview inputs stay in the source profile.

In the destination profile, choose **Import JSON** and select the file. Review the rule counts, then choose **Replace settings** to apply the backup or **Cancel** to keep the current settings. Import replaces the destination’s rule lists and feature switches in one save. The destination keeps its own **Processing** switch, so you can preview the rules in a fresh profile before turning processing on in the popup.

## Grouping rules

Choose **Add rule**, enter a URL pattern in **Applies to**, and enter a group name. The description under the field shows which pages will join that group. For a homepage, **Use entire site** expands the rule to all paths on the same scheme, hostname and port. The first enabled matching rule wins. Use the arrows to put a specific rule above a broader one.

For one page and everything underneath it, enter the page address and check **Include subpages**. For example, `example.com/team/project` covers the project page and `/team/project/issues/42`. A sibling such as `/team/project-tools` can match a later rule. The checkbox starts off and appears for page addresses with a path. Wildcard patterns keep their own matching behavior.

| Pattern | Matches |
| --- | --- |
| `https://example.com/projects/*` | Paths under `/projects/`, including nested paths. |
| `https://example.com/*` | All paths on that HTTPS host. |
| `*://example.com/*` | HTTP and HTTPS on that host. |
| `https://*.example.com/*` | Subdomains such as `docs.example.com`. Add a separate rule for the bare hostname. |

Only `*` acts as a wildcard. Path case matters. An explicit nondefault port matches that port. Omitting the port uses the scheme's default. Query strings and fragments are ignored for grouping and cannot appear in a grouping pattern.

When de-duplication finds an eligible existing copy, the incoming tab inherits its location. This also applies when the grouping switch is off. When there is no eligible duplicate, an enabled grouping rule can place the tab in a matching group.

## Duplicate policies

Choose **Add policy** and enter a site, URL or wildcard pattern in **Applies to**. The description under the field shows which pages the policy covers.

| Applies to | Pages covered |
| --- | --- |
| `example.com` | The HTTPS homepage. Add `/*` for all paths. |
| `https://example.com` | The HTTPS homepage only. Choose **Use entire site** to expand it to `https://example.com/*`. |
| `https://example.com/*` | Every path on that HTTPS host and port. |
| `https://example.com/guide#intro` | This exact URL, including its query and fragment. |
| `https://example.com/articles/*` | Paths under `/articles/`, using the same wildcard syntax as grouping. |

**Allow duplicates** excludes matching tabs from duplicate comparison, placement based on a duplicate, and closure. Grouping rules still apply independently. **De-duplicate** compares URLs using the options you choose. An enabled allow policy takes priority over all comparison policies. Otherwise, the first enabled matching comparison policy wins. Move policies up or down to set that order. Comparison options appear for **De-duplicate** when a policy can cover different URLs. Both URLs must select that policy for its options to apply. A pattern such as `example.com/*` covers both `/support` and `/careers`. Those paths still identify separate pages. A star immediately after the hostname, as in `example.com*`, matches hostname characters and leaves the path at the homepage.

| Comparison option | Effect |
| --- | --- |
| Ignore fragment (#) | Treats URLs that differ only after `#` as equivalent. |
| Ignore trailing slash | Ignores trailing path slashes while retaining the root `/`. |
| Ignore all query parameters | Treats `/search?a=1`, `/search?b=2`, and `/search` as the same page. Turn it off to use the saved list of names and query order setting again. |
| Ignore query parameter order | Ignores differences in query-name order. Repeated values with the same name retain their order. |
| Ignored query parameters | Ignores all occurrences of each listed name. Enter one exact decoded name per line. Names are case-sensitive. |

For example, a host policy for `example.com` that ignores `utm_source` and the fragment can treat `https://example.com/guide?utm_source=one#intro` and `https://example.com/guide?utm_source=two#details` as equivalent. These options affect comparison only. The tab still visits its original URL. Without a matching policy, normal URL normalization applies, and query values, trailing slashes and fragments remain significant.

## Test a URL

Expand **Test a URL**. Enter a URL to see which rules match. Add a second URL to compare duplicate behavior. The preview uses the displayed rules and feature switches in memory and works while processing is paused. It makes no network request and moves no tabs. A live open-tab exception or the placement of an existing duplicate can affect actual navigation. See [Features and behavior](features.md).

The [grouping matcher](../../src/rules/grouping.ts) and [duplicate matcher](../../src/rules/duplicates.ts) define the exact matching behavior.
