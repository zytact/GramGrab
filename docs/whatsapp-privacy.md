# WhatsApp acquisition privacy and security constraints

These constraints govern acquisition and editing of a WhatsApp **Visible Status**. They are binding on every ticket and change that touches the WhatsApp path. Where a constraint can be made unrepresentable in the type system it must be, and runtime tests cover only the edges types cannot reach.

The structural decisions live in [ADR 0001](./adr/0001-activetab-for-whatsapp-page-access.md), [ADR 0002](./adr/0002-structural-only-whatsapp-diagnostics.md) and [ADR 0011](./adr/0011-whatsapp-stream-media-through-a-page-world-reader.md). [ADR 0010](./adr/0010-whatsapp-edits-like-other-media.md) lifted the editing limits that [ADR 0004](./adr/0004-whatsapp-edit-session-retention.md) set, so a captured Status now edits and exports like any other media.

## Page access

GramGrab reaches `https://web.whatsapp.com/` through `activeTab` and `scripting`. It declares no WhatsApp `host_permissions`, persistent or optional. Access exists only for the tab a person invoked GramGrab on, and only from that invocation.

The controller runs in the isolated world. Every capture also injects a page-world reader, and the controller sends it any source that is not a page `blob:` URL, because the isolated world cannot reach media WhatsApp's service worker serves. The reader answers one read request, under that request's own ID, and stops listening after it, after a newer reader is injected, or after the transfer timeout. [ADR 0011](./adr/0011-whatsapp-stream-media-through-a-page-world-reader.md) records why and what the page can observe while it runs.

## User intent

One click, one capture. There is no session-armed mode that stays live while a person moves through Statuses, and no second per-capture confirmation - the invocation is the intent. Acquisition never begins from a timer, an observer, or any signal other than a direct invocation on the tab being viewed.

## View receipts

View receipts are controlled by WhatsApp. GramGrab causes no additional receipt and must never claim, imply, or advertise anonymous viewing. A one-time disclosure appears in the popup on the first WhatsApp-eligible tab and gates the first capture. It is not repeated per capture.

## Media handling

The page transfer is bounded: one captured item, the 64MB media cap, bounded chunks, and the transfer, idle, and absolute acquisition timers. Once capture completes, the bytes belong to the popup's edit session. Editing and export use the same code as other media, and no WhatsApp-only rule keeps that code out of storage.

The popup releases captured bytes and their blob URLs when the download starts or completes, when a capture or export fails, when a new capture replaces them, and when the popup or tab closes. There is no edit lease.

## Filenames

Filenames carry no contact display name. They use a name-free descriptor and a timestamp. A filename is the most-copied and least-controlled text GramGrab emits; once it reaches a backup index it is not recoverable.

## History

A WhatsApp history record contains exactly: source, media kind, timestamp, saved filename, and outcome. It contains no contact display name, WhatsApp-internal identifier, media key, signed URL, `captureId`, or thumbnail.

WhatsApp history entries expose no re-download affordance. The record is a receipt, not a handle.

## Diagnostics

WhatsApp failures produce a distinct structural-only diagnostic type with no field capable of holding a URL, name, or identifier. See [ADR 0002](./adr/0002-structural-only-whatsapp-diagnostics.md).

## Surfaces

WhatsApp capture, disclosure, and history are popup-only and absent from the workspace. One predicate governs all three: WhatsApp appears only where it can be acted on. The workspace runs in its own tab and cannot hold `activeTab` access to WhatsApp, so surfacing WhatsApp there would offer an action that cannot exist.

## CLI boundary

WhatsApp acquisition is browser-extension-only. The CLI advertises this in help text rather than only failing when someone tries. A WhatsApp URL passed to the CLI produces a distinct "recognized, but not available on this surface" input-rejection message with exit code 2. It is not a registry failure code and must not reuse the generic invalid-source message, which would tell a person their valid URL is malformed.

## Enforcement

- Prefer type-level enforcement: a diagnostic type with no URL-shaped field, a capture handle with no serialization path, a history record schema that rejects extra keys.
- Test the runtime edges types cannot reach: blob URLs are revoked on every failure path, and closing the popup releases the capture.
- Documentation and code review are not enforcement.
