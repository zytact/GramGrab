# Read WhatsApp stream media through a page-world reader

WhatsApp Web stopped playing every video Status from a `blob:` URL. A video that is not cached yet plays from a same-origin `https://web.whatsapp.com/stream/...` URL, and only WhatsApp's service worker can answer it. From the page's own world that URL answers `206` with `application/octet-stream`, in ranges of about 1.5 MB. From GramGrab's isolated world the same `fetch` skips the service worker and gets `404 text/html` from the network. `XMLHttpRequest` and an about:blank iframe's `fetch` do the same, so no isolated-world request reaches those bytes (#429).

Until now the controller ran in the isolated world only. The privacy contract and [ADR 0001](./0001-activetab-for-whatsapp-page-access.md) never required that. They require `activeTab` plus `scripting` and one capture per invocation.

## Decision

Each capture first injects `installWhatsAppPageReader` (`apps/extension/src/whatsapp/page-reader.ts`) into the top frame's `MAIN` world, then the isolated controller as before. Both go through `scripting.executeScript` under the same `activeTab` grant.

- The reader answers one request. The controller sends it a fresh request ID and the guarded source as JSON on a `gramgrab:whatsapp-page-read` DOM event. The reader reads the source with the page's `fetch`, asking `Range: bytes=N-` from where the last range ended. It answers on `gramgrab:whatsapp-page-read-result:<ID>` with a page `blob:` URL, or with an empty string on any failure. A late answer to a cancelled capture therefore never reaches the next capture, which may be of a different Status.
- The reader refuses `blob:` and other-origin sources. It refuses any range that skips ahead, changes the total, or totals more than the 64 MB cap.
- The controller reads the page `blob:` URL on the same path it uses for a `blob:` source, with the guard checked on every chunk and the MP4 sniff for `application/octet-stream`, then revokes it. A `blob:` source never goes through the reader.
- The reader stops listening after its one request, when a newer reader is injected, or once the 30 s transfer timeout passes. A read that reaches that deadline gives up before it creates a blob URL, even when its last range has arrived. The reader revokes the blob URL 30 s after creating it, so an unread copy lives at most about a minute after injection.

## Considered options

- **Ranged reads in the isolated world**, the fix #429 first proposed. Live, they failed with the same `404`, because the request never reaches the service worker.
- **A popup round trip.** The controller would ask the popup over the port, the popup would run a `MAIN`-world function, and the result would go back over the port. That keeps the page out of the exchange, but it needs two new port messages on both sides and passes the stream URL through the extension. Page script can already read and replace the `MAIN`-world `fetch` either way, so it bought little.

## Consequences

- While a capture runs, WhatsApp's scripts can see GramGrab. They can observe the DOM events and the `fetch` the reader makes, where the isolated controller alone left nothing for them to observe. The reader still requests only the URL WhatsApp's own player is playing.
- The bytes still come only from the page. The page was already the source of every `blob:` URL, so trusting its answer adds nothing new.
- Acquisition must still finish inside the 5 s idle and 30 s transfer timers. Typical Status videos are one 1.5 MB range and capture in under a second. A long video the service worker has not cached yet can run past those timers and fail as `WHATSAPP_ACQUISITION_FAILED`.
- Firefox supports `world: 'MAIN'` from 128, so WhatsApp capture needs Firefox 128+. The extension's floor stays at 115.
- The manifest is unchanged: no content script and no WhatsApp host permission.
