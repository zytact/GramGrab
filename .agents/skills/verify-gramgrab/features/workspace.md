# Workspace and context menus

Moving a popup session into one long-lived tab and opening Instagram sources
from the browser context menu.

## Sub-features

- `Open in tab` creates one workspace and transfers the current source,
  acquisition kind, results, selection, and export settings.
- `Go to tab` focuses the existing workspace without creating a duplicate.
- With a workspace open and a session to move, `Go to tab` first asks
  `Replace the current workspace session?`. `Replace` transfers the new state,
  `Go to tab` only focuses the workspace, and `Cancel` does neither.
- `Crop item NN` crops in place in the popup and the workspace. Opening the
  workspace with a selector open opens the same item's selector there.
- A busy popup cannot open or replace the workspace. A busy workspace refuses
  an automatic silent-batch replacement.
- The GramGrab context submenu appears for supported Instagram pages and links.
  `Open in GramGrab` fills the workspace without fetching; `Fetch with GramGrab`
  starts acquisition. Unsupported pages and links hide the root menu.

## Driving it

Fetch a multi-item source in plain `popup.html`, change selection and one frame
setting, then click `button[aria-label="Open in tab"]`. Wait for the new
`popup.html?surface=workspace` target. Its source, results, selected items, and
frame setting must match the popup. Put the frame setting on a video that is not
the first item, then download in the workspace without opening it: the saved
`_frame_MM-SS.jpg` must carry the chosen second.

Open plain `popup.html` again. Its button must read `Go to tab`. Count workspace
targets, click it, and count again. The existing workspace comes to the
front and the count stays one.

Fetch a different source in the popup. Click `Go to tab`, capture the
`#replace-dialog-title` question, and choose Cancel. The workspace keeps its
old source. Repeat and choose Replace; the same workspace target reloads with
the new source and session state. Start a download before attempting the action
once more and require the open or replace control to stay disabled.

The worker proves the menu items were registered without a human. Updating an
item that does not exist sets `lastError`, so both items answering `registered`
means the startup `removeAll` then `create` sequence succeeded. An id that was
never created, such as `gramgrab-missing`, answers `Cannot find menu item with
id gramgrab-missing`, which shows the probe can fail:

```bash
node $D eval "js/background.js" \
  "Promise.all(['gramgrab-open','gramgrab-fetch','gramgrab-missing'].map(id=>new Promise(r=>chrome.contextMenus.update(id,{},()=>r(id+': '+(chrome.runtime.lastError?.message ?? 'registered')))))).then(a=>a.join('; '))"
```

Showing and choosing the items still needs a human checkpoint, because CDP does
not expose the native menu. Check these paths in the dedicated browser:

1. Right-click a supported Instagram page. The GramGrab submenu has `Open in
   GramGrab` and `Fetch with GramGrab`.
2. Choose Open. One workspace opens with the canonical source and does not
   fetch until requested.
3. Choose Fetch on another supported Instagram page or link. The same workspace
   is replaced and begins fetching.
4. Right-click a non-Instagram page and unsupported Instagram route. GramGrab
   is absent.
5. On a non-Instagram page, right-click a supported Instagram link. GramGrab is
   present and uses the link target rather than the page URL.

Run the focused coordinator and background routing tests too:

```bash
vp test run apps/extension/src/workspace/coordinator.test.ts apps/extension/src/workspace/contracts.test.ts apps/extension/src/background.test.ts
```

## What proves it works

- There is never more than one workspace tab.
- A transfer preserves all visible session state and consumes its one-minute
  offer without stale state appearing on a later workspace.
- Cancel and Replace affect the existing workspace exactly as labelled.
- Open and Fetch use the canonical context target, including a supported link
  on an unrelated page.
- Unsupported targets expose no actionable GramGrab context menu.
- The popup, workspace, and options page load their fonts from the extension.
  `performance.getEntriesByType('resource')` lists no URL outside
  `chrome-extension://`, and `document.fonts.check('16px "Gabarito Variable"')` is `true`.

## Long results

Fetch a source with enough items to scroll, such as a Highlight or a full Instants
feed. At the top, middle and end of `.screen`, require `.workspace-dock` 18px above
the window's bottom edge and, above 860px wide, `.media-stage` still in view. The last
row must clear the dock at the end.
