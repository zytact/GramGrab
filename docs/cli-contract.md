# CLI capability contract

This document inventories the public GramGrab operations covered by protocol version 8.

## Item identity

Human-facing item numbers are 1-based and are accepted only as `HumanItemNumber`. Internal item
indexes are 0-based and remain a separate `InternalItemIndex`. An operation receives a stable
operation ID. Once the extension resolves a source, it correlates the human number with a
`MediaIdentity` containing the internal item index and, when Instagram provides one, the media ID.
A retry preserves the operation ID and resolved media identity while each transport request gets a
fresh request ID.

## Grammar

```text
gramgrab help
gramgrab version
gramgrab update
gramgrab status [--json]
gramgrab inspect SOURCE [--json]
gramgrab instants inspect [--json]
gramgrab export SOURCE [--item NUMBER ...] [--mode direct] [--json]
gramgrab export SOURCE [--item NUMBER ...] --mode frame [--at SECONDS] [--json]
gramgrab export SOURCE [--item NUMBER ...] --mode silent --reencode forbid|allow|require [--json]
gramgrab export SOURCE --plan FILE|- [--json]
gramgrab instants export [--item NUMBER ...] [--mode direct] [--json]
gramgrab instants export [--item NUMBER ...] --mode frame [--at SECONDS] [--json]
gramgrab instants export [--item NUMBER ...] --mode silent --reencode forbid|allow|require [--json]
gramgrab history list [--json]
gramgrab history remove ENTRY_ID... [--json]
gramgrab history clear [--json]
gramgrab history redownload ENTRY_ID... [--json]
gramgrab debug get [--json]
gramgrab debug export [--json]
gramgrab watch list [--json]
gramgrab watch show WATCH [--json]
gramgrab watch check WATCH...|--all [--json]
gramgrab watch add TARGET --kinds K[,K] --actions A[,A] --accept-unattended [--json]
gramgrab watch set WATCH [--kinds K[,K]] [--actions A[,A]] [--json]
gramgrab watch pause|resume|delete WATCH... [--json]
gramgrab watch move WATCH_ID... [--json]
gramgrab watch needs [--json]
gramgrab watch retry|dismiss|confirm ATTENTION_ID... [--json]
gramgrab watch recover notify retry|dismiss ENTRY_ID... [--json]
gramgrab watch inbox list [WATCH] [--json]
gramgrab watch inbox remove ENTRY_ID... [--json]
gramgrab watch inbox export ENTRY_ID... [--mode direct|frame|silent] [--at SECONDS]
  [--reencode forbid|allow|require] [--rotate 90|180|270] [--json]
gramgrab watch inbox retry ENTRY_ID PLAN_ID... [--recovery original|reencode] [--json]
```

Every command accepts `--login main|linked` (Beta, Chromium). It sets the request's `login`, so
`inspect`, `export`, `instants`, `history redownload`, and `watch` run as the main login, the
default, or the second login linked on the Watches page. A request for the linked login while none
is linked fails with `IG_LINKED_LOGIN_MISSING`, and after Instagram ended its session with
`IG_LINKED_LOGIN_ENDED`.

`SOURCE` may be a supported Instagram URL or a bare username. A bare username targets that
account's active Stories and must omit the leading `@`. For example, `gramgrab inspect instagram`
resolves `https://www.instagram.com/stories/instagram/`. To export a frame from the third Story,
run `gramgrab export instagram --item 3 --mode frame --at 5`. WhatsApp Status URLs are recognized
as browser-extension-only and are rejected before CLI transport.

`status` is the transport probe. It uses a five-second bounded wait and reports the
browser family, extension version, native-host version, protocol version, and compatibility. The
native host is browser-started and relays length-prefixed JSON frames over a per-user Unix socket
on Linux and macOS or a named pipe on Windows. `GRAMGRAB_IPC_PATH` overrides the endpoint for
development and tests.

Development native-host manifest templates live in `apps/native-host/manifests`. The complete
compatibility, registration, migration, and troubleshooting guide is in `docs/cli-setup.md`.
Automatic registration remains out of scope. A second browser profile receives an explicit
collision error and cannot remove the live profile's endpoint.

An option that takes a value is refused without one, so `export SOURCE --plan` never falls back to
exporting every item.

Repeated item operations and `--plan -` support mixed batches. JSON mode never prompts. History
removal and clearing must be explicit commands. Silent re-encoding uses the request policy and does
not prompt in JSON mode. When `--item` is omitted, the CLI performs a fresh inspection and applies
the selected mode to every resolved item. When `--mode` is omitted, direct export is used. Frame
export defaults to timestamp 5 seconds and clamps to the last valid second for shorter videos.
Frame and silent modes apply to videos. A photo in the same request downloads directly, with any
rotation or crop the operation carries.
A `--plan` operation may also carry `rotation` (`90`, `180`, or `270`, clockwise), which the
extension applies to that item's output. It may carry `crop`, `{ "x", "y", "width", "height" }` as
fractions of the frame after rotation, which the extension applies after the turn. A direct image
crop re-encodes a JPEG and a frame export crops the still. A video crop always re-encodes to H.264
through the silent-video processor: a direct crop keeps the audio and counts as consent to
re-encode, while a silent crop follows `--reencode` and `forbid` skips it. History redownload
reproduces a recorded rotation and crop. `WatchInboxExport` settings carry the same `rotation` and
`crop`, which an Avatar accepts with direct mode only. `gramgrab watch inbox export` sets rotation
with `--rotate` and no crop.

One `HistoryRedownload` looks each distinct source up once and matches every entry of that source
against that answer. Nothing is kept for the next command. A failure only the person can clear, such
as a rate limit or a missing sign-in, is shared by the later entries of that source. After any other
failed lookup the next entry tries again. A source is also looked up again when its answer is five
minutes old.

The `instants` commands never accept a Source. They inspect the authenticated active feed afresh
and apply the same item numbering and export-mode rules. Instagram returns the feed in a different
order on each request, so the extension numbers Instants newest first, and an item number names the
same Instant from one command to the next while the feed is unchanged.

Watches (Beta) are standing instructions the extension owns; the CLI only manages them. Kinds are
`posts`, `stories`, `instants`, and `avatar`, and actions are `notify`, `download`, and `collect`.
`TARGET` is a username or profile URL. `WATCH` is a username, a numeric account ID, or a Watch ID: all digits mean
an account ID, and `--account-id` or `--username` forces one reading. A username or account ID
matches only the verified Instagram login's Watches; another login's Watch is `WATCH_NOT_FOUND`. A
Watch ID, as `watch list` prints it under `watches` or `heldWatches`, names that Watch whichever
login owns it, so `set`, `pause`, `resume`, and `delete` change any Watch. `check`, `show`, and
`inbox` still reach only the login's own. `move` moves Watches, named by Watch ID, with their
baselines and inbox to the login given by `--login`; one whose account that login already watches
stays put and is listed in `alreadyWatched`, and exits 1 like an unknown Watch ID. An unverifiable
login rejects every Watch command with `IG_NOT_AUTHENTICATED` and only the stored Watch count. Only
`add` resolves its target over the network. `add` requires `--accept-unattended` on every call;
without it the rejection carries the full disclosure. An identical repeated `add` returns the
existing Watch with `created: false`, and a different configuration is `WATCH_CONFIG_CONFLICT`
naming the existing Watch. `set` replaces the kinds or actions it is given, and each newly selected
kind's first check only records a baseline. Lifecycle commands report unknown selectors in
`unknownWatches` and still apply to the others. `check` runs the selected Watches now, or every
enabled Watch of the login with `--all`, and also reports unknown selectors in `unknownWatches`.

`watch needs` lists what is waiting on the person: a failing kind, a failed or unconfirmed action,
an `IG_RATE_LIMITED` pause, a Watch store problem, or a linked login Instagram signed out. Each item
has an attention ID, and `attentionCount` in `watch list` counts the same items. Only a failed or
unconfirmed action names the operations it accepts, and `watch retry`, `dismiss`, and `confirm`
apply one of them to the given IDs. Any other item, or an operation the action does not list, is
refused with `WATCH_RECOVERY_NOT_APPLICABLE`, and an ID not in the list is reported in
`unknownAttentionIds`.

The Inbox holds what a Watch with `collect` found. `inbox list` shows its entries, for one Watch
or all of them. `inbox remove` deletes entries. `inbox export` downloads the exact recorded media
of each entry with a frozen plan, and `inbox retry` reruns plans given as ENTRY_ID PLAN_ID pairs.
`--recovery original` retries with the original download instead, and `--recovery reencode` lets a
silent export re-encode.

With notify selected, each Watch check that found something, or whose kind just started failing,
sends one notification. A problem that continues is not announced again. Clicking it opens the
Watch's Inbox tab in the options page, only for the verified login that owns it. Notifications are
an optional browser permission the options page asks for. When it is missing, or the browser does
not show a notification, that entry's notify outcome fails with `WATCH_NOTIFY_PERMISSION_DENIED`
or `WATCH_NOTIFY_FAILED` and appears in Needs you. Later checks never resend it.
`watch recover notify retry` sends it again and `dismiss` clears it. An entry without a failed,
undismissed notification is refused with `WATCH_RECOVERY_NOT_APPLICABLE`, unknown entries are
reported in `unknownEntryIds`, and either makes the exit code 1.

A Posts check pages through the grid, 12 Posts per page, and reads at most three pages per turn.
It stops at the last page or at the first page with no media new enough to count. The grid is not
newest first: pinned Posts lead it, and an older Post can sit above newer ones, so a page that only
reaches older media does not stop it. A Post already seen never stops it. A collab Post counts when
the watched account owns it or is one of its co-authors. A longer check reports `catchUp: true` and
continues from its cursor after the round's other Watches, within the eligibility window it started
with. The cursor lives only in the browser session, so a browser restart starts the traversal again
from the first page, and discoveries already recorded are not repeated. A Post repeated between
pages, a repeated cursor, or a page that claims more without a cursor fail the check with
`WATCH_CHECK_INCOMPLETE` and keep the baseline and last success. So do a body that is not JSON, a
GraphQL `errors` answer, a Post of another account, a publication time in the future, and an
inexact media identity or Sidecar. The kind's `KindProblem` in `watch list` and `watch show` names
which one in `reason`. Only a page that does not decode is `IG_RESPONSE_SHAPE_UNKNOWN`. A new Post sitting below a whole
page of older media, or an item missing beyond the stopping page, is an accepted limit, not a
guarantee of a complete snapshot.

An Instants check reads the verified login's own active Instants feed, once per round and shared by
every Watch in it, and keeps the items whose owner is the Watch's account, in any order. Coverage is
that feed: an Instant that never appeared in it, or left it before a check, is not found, and
nothing promises 30 days of Instants. One malformed or unknown item in the feed fails the Instants
check of every Watch that read it.

Media the person fetches counts as seen. `inspect`, `export`, and their `instants` forms, like the
popup and workspace, mark each fetched Post, Sidecar, Story, and Instant seen for the verified
login's Watches of its author or co-authors, whether or not it is downloaded. The next check of
that kind skips it: no notification, download, or inbox entry. A Sidecar is seen as a whole. An
entry a check already found keeps its pending actions. Avatars and Highlights are never marked.

Avatar and Posts checks first confirm the account's current username by its account ID and follow
a confirmed rename. An Avatar check then finds the account's exact record in Instagram search and
compares its opaque picture ID with the last one seen. A new ID is a change even when the picture
looks the same, and returning to an earlier picture counts again. A rotated picture URL is not a
change. A missing or ambiguous picture ID fails the check and keeps the last one. How Instagram
reports a removed or default picture, and whether other endpoints share this ID, has not been
observed, so those cases fail closed rather than count as changes.

JSON progress is newline-delimited on stderr. Numeric updates are coalesced to 0%, 25%, 50%, 75%,
and 100% milestones per item and phase. The CLI always emits phase changes.

A terminal result is the command's result or its rejection, with or without `--json`. With
`--json`, the CLI prints the terminal result as one JSON object on stdout. A completed command
prints its result. A rejected command prints its failure, such as
`{"failure":{"code":"INPUT_INVALID_SOURCE_URL","scope":"batch"},"_tag":"CommandFailure"}`. A script
reads one JSON object from stdout either way. A `_tag` of `CommandFailure`, `ValidationFailure`,
`BrowserFailure` or `TransportFailure` means rejection, and any other `_tag` names a result.
Without `--json`, a result prints on stdout and a rejection prints on stderr. An export whose media
lookup fails, such as while signed out or rate limited, is rejected with that cause in every mode.

Some commands end with no terminal result. Examples are refused arguments, an unreachable
extension, a dropped connection, a passed deadline, a cancel, or an `export` or `instants export`
without `--item` whose inspection finds no items. The CLI then prints an error on stderr, as
`{"type":"error","message":...}` with `--json`. Stdout stays empty.

Exit 0 means full success. Exit 1 means command rejection, at least one unsuccessful item outcome,
or an unknown Watch selector or entry ID. Exit 2 means no terminal result. A rejection exits 1 even
when its failure is a `TransportFailure` such as `PROTOCOL_VERSION_UNSUPPORTED`. A `history
redownload` entry that fails is an unsuccessful item outcome.

## Capability inventory

| Existing behavior                                                        | Protocol command or event                                                   | Progress and edge behavior                                                                          |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Resolve Post, shortcode Reel, Sidecar, Story, Highlight, or Avatar media | `Inspect`                                                                   | `resolving`; source and Instagram failures retain their registered codes                            |
| Inspect the authenticated active Instants feed                           | `InstantsInspect`                                                           | `resolving`; no Source; marks fetched Instants seen for Watches of their owners                     |
| Export active Instant photos and videos                                  | `InstantsExport.operations`                                                 | Fresh inspection supplies signed URLs and stable media identity                                     |
| Select one or more media items                                           | `Export.operations`                                                         | Reject zero, negative, missing, or out-of-range human item numbers before execution                 |
| Download an original image or video                                      | `DirectExport`                                                              | `direct-download`; success means the browser accepted the download                                  |
| Export a video frame                                                     | `FrameExport`                                                               | `frame-metadata`, then `frame-export`; original download remains an explicit recovery action        |
| Remove audio by stream copy                                              | `SilentExport` with `forbid` or `allow`                                     | `silent-inspection`, `silent-copy`, `silent-validation`; copy failure may offer re-encode           |
| Remove audio by re-encoding                                              | `SilentExport` with `allow` or `require`                                    | `silent-reencode`; decline is a correlated `ItemSkipped` outcome                                    |
| Run mixed direct, frame, and silent work                                 | One `Export` with multiple operations                                       | Each event carries the request ID and item progress carries operation ID plus human item number     |
| Retry or choose original/re-encode fallback                              | A new `Export` preserving operation ID and media identity                   | Every retry has a fresh request ID; recovery does not erase the prior outcome                       |
| List download history                                                    | `HistoryList`                                                               | `history`; returns only the extension-owned durable history                                         |
| Remove selected history entries                                          | `HistoryRemove`                                                             | Explicit entry IDs; partial or unknown IDs are reported, not silently broadened                     |
| Clear download history                                                   | `HistoryClear`                                                              | Destructive action must be explicitly requested                                                     |
| Download from history                                                    | `HistoryRedownload`                                                         | Uses extension resolution and download behavior, never CLI-side media fetching                      |
| Read supported diagnostics                                               | `DebugGet`                                                                  | `diagnostics`; structural-only version-2 report                                                     |
| Export a diagnostic report                                               | `DebugExport`                                                               | Exports the structural-only version-2 report                                                        |
| List and inspect Watches                                                 | `WatchList`, `WatchShow`                                                    | Verifies the signed-in login first; Watches no signed-in login checks appear as `heldWatches`       |
| Add a Watch                                                              | `WatchAdd`                                                                  | Requires the per-call disclosure acknowledgement; duplicates return or point to the existing one    |
| Change a Watch's kinds or actions                                        | `WatchSet`                                                                  | Replaces the supplied sets; initialized baselines are kept                                          |
| Pause, resume, or delete Watches                                         | `WatchLifecycle`                                                            | Unknown selectors are reported per Watch; deletion keeps files and History                          |
| Move Watches to another login                                            | `WatchMove`                                                                 | By Watch ID; keeps baselines and inbox; an account the login already watches stays put              |
| Check Watches now                                                        | `WatchCheck`                                                                | Selected Watches or all enabled ones; unknown selectors are reported per Watch                      |
| List and act on what needs the person                                    | `WatchNeeds`, `WatchAttentionRecover`                                       | Only failed or unconfirmed actions accept operations; others are refused per ID                     |
| List, remove, export, or retry Inbox entries                             | `WatchInboxList`, `WatchInboxRemove`, `WatchInboxExport`, `WatchInboxRetry` | Export uses the entry's frozen plan; unknown entry IDs are reported in `unknownEntryIds`            |
| Retry or dismiss a failed notification                                   | `WatchRecover`                                                              | The CLI exposes only `watch recover notify`; inapplicable entries are refused, unknown IDs reported |
| Export and import Watches                                                | `WatchesExport`, `WatchesImport`                                            | Options page only, no CLI verb yet; import needs the disclosure and confirms each added account     |
| Popup layout, workspace layout, navigation, selection controls           | UI-only                                                                     | No protocol operation because these present operations rather than define new behavior              |

## Event and failure semantics

Every request decodes through `Request` and produces versioned `Event` envelopes. Long-running work
emits `Accepted`, zero or more `Progress` events, then `Completed` or `Rejected`. A completed mixed
batch contains correlated success, failure, or skipped outcomes per item.

Transport failures, browser or extension availability failures, request validation failures, and
command failures are distinct tagged variants. Existing operation failures retain the stable codes
from `docs/error-model.md`. Diagnostic causes are intentionally not part of the public protocol
failure payload.
