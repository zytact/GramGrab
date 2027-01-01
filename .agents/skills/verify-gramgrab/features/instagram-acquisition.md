# Instagram acquisition

Turning an Instagram location into a list of media items a person can look at
and pick from. Everything downstream (selection, export modes, history) starts
here.

## Sub-features

- Source acquisition: a post, reel, story, highlight, or profile URL. The popup
  and workspace require a URL. The CLI also accepts a bare username for that
  account's active Stories. A profile URL resolves its Avatar and Highlight covers.
- [Story expiry](./story-expiry.md): relative time on Story results and an
  absolute UTC `expiresAt` in CLI inspection.
- URL canonicalisation on blur, and auto-detection from the active tab, which
  pre-fills the field and shows `Instagram URL detected. Ready to fetch.`
  `chrome.action.openPopup()` from the worker opens the real popup for this; see
  [Non-WhatsApp run](./non-whatsapp-run.md).
- Instants: the signed-in account's own feed, fetched without a URL from
  `i.instagram.com/graphql_www`, because the web GraphQL host answers it with
  `null` (#295). Reads the Instagram CSRF cookie, which is why the manifest asks
  for `cookies`.
  Instagram returns the feed in a different order on every request, so the
  extension numbers Instants newest first. An item number from `instants
  inspect` names the same Instant in a later `instants export --item N` while
  the feed is unchanged. An Instant posted in between shifts every number by
  one, which is expected and not the #437 regression.
- Login choice (Beta, Chromium): once a second login is linked, a `Login`
  select (`#instagram-login`) next to Fetch picks Main or Linked, and the CLI
  takes `--login main|linked`. Main is the default. See
  [Linked login](./linked-login.md).
- Failure presentation: every failure renders a title, an explanation, and its
  symbolic code, plus whichever recovery actions apply (`Fetch source again`,
  `Open in Instagram`, `Copy diagnostics`). `docs/error-model.md` is the registry.

## How to get to it (user POV)

Two entry points render the same React root, and both must be considered:

- **Popup**: click the toolbar icon. Paste a URL, press Enter or click
  the `Fetch Media` arrow. `Load Instants` fetches the feed instead.
  `Back to home` on the results sets them aside, edits included, and Home offers
  `Back to your N items` until a new fetch replaces them.
  A failed fetch returns focus to the URL field, and editing it clears the error.
- **Workspace**: click the `Open in tab` icon at the top right, which opens
  `popup.html?surface=workspace` as a full tab and hands over the current
  session. The button becomes `Go to tab` once one exists.

The CLI is a third entry point: `gramgrab inspect SOURCE`.

## Driving it with the harness

The toolbar popup closes on focus loss, so open the same document as a tab. Use
`?surface=workspace` for the workspace entry point and plain `popup.html` for
the popup one; both need driving when a change touches shared UI.

```bash
cd "$(git rev-parse --show-toplevel)" && . ./.local/verify/session.env
D=.agents/skills/verify-gramgrab/scripts/drive.mjs

node $D open "chrome-extension://$GRAMGRAB_EXT_ID/popup.html?surface=workspace"
node $D wait "popup.html?surface" "Load Instants"
node $D shot "popup.html?surface" "$EV/before-fetch.png"

# type into the real field and click the real button
node $D type "popup.html?surface" "#source-url" "https://www.instagram.com/p/SHORTCODE/"
node $D click "popup.html?surface" ".fetch-row button"
node $D wait "popup.html?surface" "found" 60000
node $D shot "popup.html?surface" "$EV/after-fetch.png"
```

Setting `.value` through the prototype setter before dispatching `input` is what
makes React see the change. Assigning `i.value` alone does nothing.

The same acquisition over the CLI:

```bash
node apps/cli/bin/gramgrab.mjs inspect https://www.instagram.com/p/SHORTCODE/ --json
node apps/cli/bin/gramgrab.mjs instants inspect --json
```

A profile URL is its own path, so drive it on its own. It spends three or four
requests: the account's first Posts page, its profile page when it has no Posts,
then the ID-keyed profile for the Avatar and the Highlights tray together. A
Story URL spends the same lookup, then the Story request. A Highlight URL
spends only its Highlight request, which is the Story request with
`highlight:<id>` as its reel ID. The first Posts, Story, Highlight or ID-keyed
profile request a worker sends adds one read of the instagram.com home page for
the `fb_dtsg` token, which the worker then keeps in memory. A refused home page
fails the operation with that refusal, such as `IG_RATE_LIMITED`, and sends no
query.

```bash
node apps/cli/bin/gramgrab.mjs inspect https://www.instagram.com/instagram/ --json
```

## What proves it works

- Home gives way to a grid with one `.media-item` per item, and the count label
  reads `N items found`. One item opens on the stage directly.
- `inspect --json` exits 0 and prints an `InspectResult` whose `items` carry an
  `itemNumber` and a `mediaIdentity`.
- `Load Instants` in the workspace shows `N items found`,
  and `instants inspect --json` exits 0 with the same count.
  Two `instants inspect --json` calls a few seconds apart list the same
  `mediaIdentity.mediaId` sequence, newest `filenameHint` timestamp first. A
  different order between calls is the #437 regression: `--item N` then
  exports whatever Instant the second fetch put at N.
  An opened Instant names who shared it and how long ago, and its thumbnail is a
  squircle (`.media-open[data-instant="true"]`). The feed shows friends' posts, so
  keep its screenshots local.
  `IG_RESPONSE_SHAPE_UNKNOWN` here is the #295 failure, so read the request the
  worker sent before blaming the schema. Quote the count and code in a PR, not a
  screenshot: Instant cards show other accounts' usernames.
- A profile URL exits 0 with the Avatar as item 1, `mediaIdentity.mediaId`
  `profile-avatar:<username>:<pictureId>` and `filenameHint` `<username>_profile`, then one
  item per Highlight cover. The workspace reads `1 ITEM FOUND` for an Avatar
  alone. Zero items is
  a failure of this path, not an account with nothing to show. An Avatar with no
  covers means Instagram refused the tray; see the gotcha below before calling
  it a regression.
- A Highlight URL such as `/stories/highlights/18194686561332120/` (one of
  `instagram`'s) exits 0 with one item per Highlight item. Each `filenameHint`
  is `<highlight ID>_<media pk>`, with no `highlight:` prefix, so the download
  name has no colon.
- On failure, the UI shows the code from `docs/error-model.md` in
  `.download-attempt-summary code` and offers only the recoveries that failure
  allows. Capture the code, not a paraphrase of the message.
- A source that names nothing fails as not found, never as a format change.
  A Post URL whose shortcode names no media, such as `/p/DgdB5BjNPp1/` (the
  last character of a real one changed), shows `SOURCE_MEDIA_NOT_FOUND`. An
  account that does not exist, by profile or Story URL, shows
  `SOURCE_USERNAME_UNRESOLVED`. Both offer only `Open in Instagram`, and
  `inspect --json` exits 1 with the same code. `IG_RESPONSE_SHAPE_UNKNOWN`
  here is the #447 regression. Avoid `/p/AAAAAAAAAAA/` as the missing Post: it
  decodes to media ID 0, which proves less.

## Gotchas

- A fetch as the linked login fails with `IG_LINKED_LOGIN_MISSING` when no
  login is linked and `IG_LINKED_LOGIN_ENDED` when Instagram signed it out. The
  requests it sends carry `gg_login=linked`, so filter on that marker when
  reading the worker's network log.
- Story, highlight, profile, and Instants requests need a session. Against a profile
  that was never signed in they fail, or sit on `resolving` until the acceptance
  window and then the terminal deadline apply. Run `scripts/signin.sh` once
  before calling any of this verified, and check `document.cookie` on
  instagram.com if a run starts failing the way a logged-out one would.
- Do not use the developer's real Instagram account for a scripted run that
  downloads. Fetching is a read; treat account choice as the user's call.
- `inspect` and `export` hit real Instagram. Rate limits are a real outcome and
  a real failure code, not a flaky test. `docs/instagram-protocol.md` covers
  what to do when the request shape itself stopped working.
- Read _Known server behavior_ in `docs/instagram-protocol.md` before calling
  an Instagram failure a bug. It covers the retired REST username lookups
  (#301), the Posts queries' Origin and `fb_dtsg` (#313), the Stories query that
  moved to `/api/graphql` (#357), the ID-keyed profile query that followed it
  (#367), the Highlights tray 403, the Instants
  query on the web host, and the answers for a missing Post or account (#447). A
  person's 429 never pauses Watches; see [Watches](./watches.md#rate-limit-pause).
- `SOURCE_SERVER_FAILED` on every profile and Story URL is the #313 failure:
  Instagram answered the Posts query with its home page. Confirm the worker's
  Origin rule is installed before blaming the token:

  ```bash
  node $D eval "js/background.js" \
    "chrome.declarativeNetRequest.getSessionRules().then(r=>JSON.stringify(r))"
  ```

  One rule with `requestHeaders` setting `origin` is the healthy answer.
- `SOURCE_USERNAME_UNRESOLVED` for an account that plainly exists means neither
  its Posts page nor its profile page named it. Check both by hand from the
  service worker before treating it as a code bug.
- On a profile run, read `instagram-requests` from the worker before and after:
  three new `attempts` (four with the home page read) and one item is the
  tray's 403 refusal, not a bug in the lookup. Covers stay unproven live until
  the tray answers again.

  ```bash
  node $D eval "js/background.js" \
    "new Promise(r=>chrome.storage.local.get(['instagram-requests'],v=>r(JSON.stringify(v))))"
  ```

- A Post or Reel URL resolves through REST `/api/v1/media/<id>/info/` and sends
  nothing else, so it never reads the home page. A non-terminal HTTP failure
  falls back to the shortcode GraphQL requests. A dropped connection is repeated
  once and then reported as `SOURCE_NETWORK_FAILED`, with no fallback. REST's 400
  `Invalid media_id <id>` is terminal: it ends as `SOURCE_MEDIA_NOT_FOUND`
  after that one request. Each `/api/graphql` form POST
  among them reads the home page once for its LSD token. That read also refreshes
  the `fb_dtsg` token. A 429 stops the lookup. Other home page failures allow
  the POST without LSD. To count the reads, run one plain inspect first, since a Watch's
  viewer check at startup also reads the home page. Then force every GraphQL
  candidate to fail and count the worker's home page reads:

  ```bash
  T=.agents/skills/verify-gramgrab/scripts/throttle.mjs
  node $T /api/v1/media/ 503 > .local/verify/rest.log & REST=$!
  node $T graphql 400 > .local/verify/gql.log & GQL=$!
  until grep -q attached .local/verify/rest.log && grep -q attached .local/verify/gql.log; do sleep 0.2; done
  node $D eval "js/background.js" "performance.clearResourceTimings()"
  node apps/cli/bin/gramgrab.mjs inspect https://www.instagram.com/reel/SHORTCODE/ --json
  node $D eval "js/background.js" \
    "performance.getEntriesByType('resource').filter(e=>e.name==='https://www.instagram.com/').length"
  kill $REST $GQL
  ```

  3 is healthy, one read per form request. The inspect exits 1 with
  `IG_REQUEST_REJECTED` after 9 requests: REST, 3 home page reads, and 5 refused
  GraphQL requests, which `gql.log` lists. With `graphql 500` instead, the same 9
  requests end as `SOURCE_SERVER_FAILED`.
- Image thumbnails are `loading="lazy"` and can sit unloaded in a driven tab for
  the whole wait, with `img.complete` false and no failure placeholder, even
  while `document.visibilityState` reads `visible`. Run
  `node $D activate "popup.html?surface"` right before the `shot`; that pair
  captured the loaded thumbnail where a bare `shot` captured a blank one. A
  blank thumbnail without `.thumb-placeholder` is this, not a failed preview.
- A fetch of an account that has a Watch also marks the media seen for that Watch,
  after at most one viewer request. See Fetched media is seen in [Watches](./watches.md).
- `ResponseShapeUnknown` means Instagram changed a payload. That is a fixture
  and schema task (`vp run generate:ig-fixtures`), not something to work around
  in the harness.
