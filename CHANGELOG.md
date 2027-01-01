# Changelog

## [4.15.0](https://github.com/zytact/GramGrab/compare/v4.14.0...v4.15.0) (2027-01-01)


### Features

* **ui:** give the extension a new icon of a hand grabbing a photo ([4f561c4](https://github.com/zytact/GramGrab/commit/4f561c4cf76566fc9622fbd774fd835b77c5bc7d))
* **ui:** give the extension an icon that matches the redesign ([c46ea95](https://github.com/zytact/GramGrab/commit/c46ea955af075d5b0a49e15872b5a28a9ef01d85))

## [4.14.0](https://github.com/zytact/GramGrab/compare/v4.13.0...v4.14.0) (2027-01-01)


### Features

* **popup:** mark edited items and make History entries clear and undoable ([62b5645](https://github.com/zytact/GramGrab/commit/62b5645e9778ecd2bf488e22a7ad3096ab40f4b3))
* show what was edited, undo History removals, and keep selections across filters ([06106bf](https://github.com/zytact/GramGrab/commit/06106bf148a0b83015fb7343216958596ed63788))
* **watches:** keep the selection across filters and give the editor room ([347cd65](https://github.com/zytact/GramGrab/commit/347cd65503863683528ef6a62756a4e5096c436b))


### Bug Fixes

* make Undo, fetching and dialogs work from the keyboard ([4ef6759](https://github.com/zytact/GramGrab/commit/4ef67599a0960f5c52c0472fd562d09fef170236))
* **native-host:** clean up the socket when stopped right after starting ([c9d6dc3](https://github.com/zytact/GramGrab/commit/c9d6dc3ff67545313cf3df7e49dc7736358408aa))
* **native-host:** clean up the socket when stopped right after starting ([a1d5270](https://github.com/zytact/GramGrab/commit/a1d5270945be4d0bea699755c5af275080f2ce66))
* **popup:** drop History Undo after Clear, and let the editor close while loading ([1c6c98d](https://github.com/zytact/GramGrab/commit/1c6c98d9a0d1755d6ce6f11be2b72882d49d5e0c))
* **popup:** keep focus and clear stale errors around a fetch ([5bd60ba](https://github.com/zytact/GramGrab/commit/5bd60bab709226dc0f9da1cd41a0174e9e4ab107))
* **popup:** use native dialogs so Escape and Tab behave ([8533966](https://github.com/zytact/GramGrab/commit/853396619e629b2635fd59e8febe17d975404e2d))
* **watches:** give the Undo toast one record and its own timer ([73410c9](https://github.com/zytact/GramGrab/commit/73410c981fb1bae4346c2babe60bb9d03ca15583))
* **watches:** keep the Undo countdown and ticks honest ([60e21f3](https://github.com/zytact/GramGrab/commit/60e21f31713d384fa209bf9706edb9f8229d4b03))
* **watches:** name inbox controls and make Undo work from the keyboard ([bf2370d](https://github.com/zytact/GramGrab/commit/bf2370da6c0950ce5824c978157254e2dc9aea39))
* **watches:** never move focus after a filter change ([3fffc73](https://github.com/zytact/GramGrab/commit/3fffc73358ccee1c88afab5295fa931bb86aac54))
* **watches:** undo what each login can restore ([6dc83d7](https://github.com/zytact/GramGrab/commit/6dc83d706a9632436f39402e4f9c2e7b09be9ce7))

## [4.13.0](https://github.com/zytact/GramGrab/compare/v4.12.0...v4.13.0) (2027-01-01)


### Features

* **ui:** keep crimson for actions and give problems their own color ([f884fda](https://github.com/zytact/GramGrab/commit/f884fdac78ab40e7edbde4b760543af33a9f2a74))
* **ui:** make problems and expiring Stories easy to spot ([d7434d1](https://github.com/zytact/GramGrab/commit/d7434d1b156b6bee8d58218ec38d056b0658fd7d))
* **ui:** make Stories under 6 hours from expiry stand out ([0ab65a0](https://github.com/zytact/GramGrab/commit/0ab65a0ba4e7e5399fe1cf4e9daa4e1c7e686d8e))


### Bug Fixes

* **popup:** ignore late replies for results that were left ([1193590](https://github.com/zytact/GramGrab/commit/1193590dce0f436da4fac5eb7f6688dfd05ce5f5))
* **popup:** keep fetched items and their edits after going home ([e143474](https://github.com/zytact/GramGrab/commit/e1434748954044dfb2e6cefef4719fbf9fb789b3))
* **popup:** keep set-aside items when a new fetch fails or finds nothing ([58db08c](https://github.com/zytact/GramGrab/commit/58db08c500392f13dc391f6c8160ac6eebd1ece3))
* **popup:** let failed previews and frames load again after returning ([6e960d2](https://github.com/zytact/GramGrab/commit/6e960d2e13e7c1bc1d82ed02e5db4812eaba5d4e))
* stop losing edits in the Watches inbox and popup ([6a00bae](https://github.com/zytact/GramGrab/commit/6a00baebb14c6e96c5cdd0b9cf5e3941d8b2c7fa))
* **ui:** style urgent labels everywhere and keep ghost buttons quiet in cards ([6d4ef90](https://github.com/zytact/GramGrab/commit/6d4ef90a4493295268449bfb20af6b3b8daca118))
* **watches:** confirm a Watch deletion where the button was ([67c4ca3](https://github.com/zytact/GramGrab/commit/67c4ca35fb354a8cacb3b30d43a7c044764cdb76))
* **watches:** keep inbox edits until the selection clears ([ebb1183](https://github.com/zytact/GramGrab/commit/ebb1183cca31a76e5d740bae9258393a236875ef))
* **watches:** keep the inbox selection bar readable in narrow windows ([46684da](https://github.com/zytact/GramGrab/commit/46684da49e6cec1414f80052aafa0683e3e6b13d))
* **watches:** keep the selection bar label clear of its buttons ([03aaf1f](https://github.com/zytact/GramGrab/commit/03aaf1f2387b76f9b5cd130986d03ec59dc90768))
* **watches:** stack the undo toast above the selection bar ([348abb9](https://github.com/zytact/GramGrab/commit/348abb9dde200281f4e3aa4ac221933c42607edd))
* **watches:** unlock the inbox when the editor closes mid-load ([6dd355d](https://github.com/zytact/GramGrab/commit/6dd355d767695a4884e31d1f5aa241d15aab0bf7))
* **workspace:** keep the Download button and preview in view while scrolling ([cafa407](https://github.com/zytact/GramGrab/commit/cafa407fce76cf53a2bbffc3296bf9348a44dc7b))
* **workspace:** keep the Download button in view while scrolling ([aeda323](https://github.com/zytact/GramGrab/commit/aeda323f1c340ab1d859a5a730d7edeb0b01949c))

## [4.12.0](https://github.com/zytact/GramGrab/compare/v4.11.10...v4.12.0) (2027-01-01)


### Features

* **editor:** edit photos and videos at full size, and crop without leaving the popup ([#525](https://github.com/zytact/GramGrab/issues/525)) ([3c0e3a2](https://github.com/zytact/GramGrab/commit/3c0e3a20d8aaaddebc86c2c91efbdaf8650ae346))
* **popup:** see what is about to expire from a simpler 400x600 popup ([#526](https://github.com/zytact/GramGrab/issues/526)) ([fe1cd36](https://github.com/zytact/GramGrab/commit/fe1cd3620e90382d6a6fd8bb2537b0801005f04d))
* **ui:** give every screen the new Rings look in light and dark ([#524](https://github.com/zytact/GramGrab/issues/524)) ([bdcaf9e](https://github.com/zytact/GramGrab/commit/bdcaf9e4d3c0a8123313e6030a1a15356ef73d45))
* **watches:** sort the inbox faster with a list and a large preview ([#527](https://github.com/zytact/GramGrab/issues/527)) ([1c117e9](https://github.com/zytact/GramGrab/commit/1c117e92920ee2cb145b150218bf330e9570b5c2))

## [4.11.10](https://github.com/zytact/GramGrab/compare/v4.11.9...v4.11.10) (2026-12-26)


### Bug Fixes

* **avatar:** load profile pictures in browsers without URL.parse ([#516](https://github.com/zytact/GramGrab/issues/516)) ([35a716b](https://github.com/zytact/GramGrab/commit/35a716b4de5d36def3d9940de7b16ebb54f9be4c))
* **cli:** reject missing plan paths before exporting media ([#513](https://github.com/zytact/GramGrab/issues/513)) ([3ef0421](https://github.com/zytact/GramGrab/commit/3ef04217af274f1863d75de85df310e8270ba9b5))
* **export:** preserve login and rate limit failures in processed exports ([#514](https://github.com/zytact/GramGrab/issues/514)) ([a0df092](https://github.com/zytact/GramGrab/commit/a0df092bd2cbf6bef33a51b803dee0257097e87a))
* **whatsapp:** reload the captured video on frame retry ([#517](https://github.com/zytact/GramGrab/issues/517)) ([1d2463d](https://github.com/zytact/GramGrab/commit/1d2463dd75a133eaf9c488ff98450872a012eb6b))
* **workspace:** clear remove audio when replacing fetched media ([#515](https://github.com/zytact/GramGrab/issues/515)) ([9e0b149](https://github.com/zytact/GramGrab/commit/9e0b149cedbdfc7046193cae2bd4a9e5b25ca7f0))

## [4.11.9](https://github.com/zytact/GramGrab/compare/v4.11.8...v4.11.9) (2026-12-26)


### Performance Improvements

* **download:** start photos at once instead of after every silent video ([#506](https://github.com/zytact/GramGrab/issues/506)) ([dad2dbb](https://github.com/zytact/GramGrab/commit/dad2dbbb17d219eb3527b389153661a8d16383f9))
* **history:** re-download many items from one post 10x+ faster with a single lookup ([#507](https://github.com/zytact/GramGrab/issues/507)) ([03f7b58](https://github.com/zytact/GramGrab/commit/03f7b5825f39e147f44dbbc3bd579ff34625a7d1))
* **instagram:** stop a post lookup after two unanswered requests ([#509](https://github.com/zytact/GramGrab/issues/509)) ([4b437a3](https://github.com/zytact/GramGrab/commit/4b437a3de4a62d8aa3331cde8fb2048f77f32ac6))
* **silent:** stop CLI and Watches video exports leaving gigabytes of temp files ([#505](https://github.com/zytact/GramGrab/issues/505)) ([757fc45](https://github.com/zytact/GramGrab/commit/757fc45426f88450b287bd7869e4c24fe80552a1))
* **watch:** cut background wake work 5x+ for 50 Watches by skipping idle ones ([#498](https://github.com/zytact/GramGrab/issues/498)) ([5b89a33](https://github.com/zytact/GramGrab/commit/5b89a33a26a16e5bdf6153866a5bf20c93198c8b))
* **watch:** reuse the account confirmed by Find account ([#508](https://github.com/zytact/GramGrab/issues/508)) ([1415a08](https://github.com/zytact/GramGrab/commit/1415a08590a1910fb1b39d373312b84376f77700))
* **watch:** save new Watch media up to 15x faster by skipping a page read per item ([#496](https://github.com/zytact/GramGrab/issues/496)) ([2351a82](https://github.com/zytact/GramGrab/commit/2351a82f01c0347526d766257431b56389edc71b))
* **watch:** stop big Watches inboxes freezing on every click, 14x+ faster on slow devices ([#497](https://github.com/zytact/GramGrab/issues/497)) ([2280654](https://github.com/zytact/GramGrab/commit/2280654f62a376c6c3938a7ea0c32ddca48a3893))

## [4.11.8](https://github.com/zytact/GramGrab/compare/v4.11.7...v4.11.8) (2026-12-25)


### Performance Improvements

* **watch:** load inbox videos for Frame 10x faster and stop failing above 48 MB ([#487](https://github.com/zytact/GramGrab/issues/487)) ([25b3900](https://github.com/zytact/GramGrab/commit/25b3900ad93c341328643f760e8cb0cc0e814258))

## [4.11.7](https://github.com/zytact/GramGrab/compare/v4.11.6...v4.11.7) (2026-12-19)


### Bug Fixes

* **watch:** name accounts an import left out by username, not ID ([#482](https://github.com/zytact/GramGrab/issues/482)) ([a34625d](https://github.com/zytact/GramGrab/commit/a34625d850c1b4f5a0e0f2bd4e54705b3fd9590c))

## [4.11.6](https://github.com/zytact/GramGrab/compare/v4.11.5...v4.11.6) (2026-12-19)


### Bug Fixes

* **watch:** stop one unavailable account from blocking a Watches import ([#480](https://github.com/zytact/GramGrab/issues/480)) ([ee4b917](https://github.com/zytact/GramGrab/commit/ee4b9174d132f4b9000b16501213673fb6e57ac0))

## [4.11.5](https://github.com/zytact/GramGrab/compare/v4.11.4...v4.11.5) (2026-12-15)


### Bug Fixes

* **extension:** resolve React Compiler lint findings and re-enable the rules ([9ef984a](https://github.com/zytact/GramGrab/commit/9ef984afc3dd557c9e463a7e4581c3f3b18fe01c))
* **extension:** share one clock between the check-now button and its status ([e3244a3](https://github.com/zytact/GramGrab/commit/e3244a32a94f86d6dc47283abd31242b5bc93f39))
* **extension:** turn the React Compiler lint rules back on and fix all 15 findings ([7538e18](https://github.com/zytact/GramGrab/commit/7538e187e37a09bdd74edcf91560e5998f9c7105))
* **native-host:** exit on SIGTERM so the CLI recovers without a browser restart ([#457](https://github.com/zytact/GramGrab/issues/457)) ([564e2cc](https://github.com/zytact/GramGrab/commit/564e2cc3b2d53c2363f6a090e0674e885a796a3e))
* **whatsapp:** capture video Statuses that WhatsApp now streams through its service worker ([#478](https://github.com/zytact/GramGrab/issues/478)) ([78cfd01](https://github.com/zytact/GramGrab/commit/78cfd014bbe095a44c778f2e480238a43843f2cd))

## [4.11.4](https://github.com/zytact/GramGrab/compare/v4.11.3...v4.11.4) (2026-12-12)


### Bug Fixes

* **cli:** exit 1 when history redownload fails or names an unknown entry ([#460](https://github.com/zytact/GramGrab/issues/460)) ([b56592a](https://github.com/zytact/GramGrab/commit/b56592a37c6cf5223053b764244670dd54c21cee))
* **cli:** list watch recover notify in help and the watch usage error ([#464](https://github.com/zytact/GramGrab/issues/464)) ([ba1f9f1](https://github.com/zytact/GramGrab/commit/ba1f9f1fbaea3572e519ca9611da4ae75ec4c175))
* **instants:** make CLI Instant item numbers stable so silent exports stop failing ([#459](https://github.com/zytact/GramGrab/issues/459)) ([914142c](https://github.com/zytact/GramGrab/commit/914142ccc5311e940746e3afeeefa0bde50b0ee5))
* **ipc:** stop other local users from hijacking the fallback socket ([#456](https://github.com/zytact/GramGrab/issues/456)) ([4522246](https://github.com/zytact/GramGrab/commit/452224657a1e6f20f15f63d3eb3d527cc8ffc8ef))
* **manifest:** stop Firefox below 115 and Chromium below 111 from installing GramGrab ([#462](https://github.com/zytact/GramGrab/issues/462)) ([19d479b](https://github.com/zytact/GramGrab/commit/19d479b9654b10e541b4073d970aca3cf2df0c0d))
* **popup:** stop History re-download success from showing as an error ([#465](https://github.com/zytact/GramGrab/issues/465)) ([9ccb3b9](https://github.com/zytact/GramGrab/commit/9ccb3b94be2e1db0ca41e0ba25a722ee311d6719))
* report missing posts and accounts as not found instead of a format change ([#454](https://github.com/zytact/GramGrab/issues/454)) ([0e32ef2](https://github.com/zytact/GramGrab/commit/0e32ef2f36cacb6e55a759caf406399c66448a77))
* **runner:** close the runner window when an export is cancelled while it opens ([#467](https://github.com/zytact/GramGrab/issues/467)) ([8a83f80](https://github.com/zytact/GramGrab/commit/8a83f80e88d46e7d00ae1d25cf8ee847104d3c63))
* **watch:** show the signed-out linked login in Needs you so its count matches the badge ([#469](https://github.com/zytact/GramGrab/issues/469)) ([cfb67ca](https://github.com/zytact/GramGrab/commit/cfb67ca4ab548ddaf0eba6fc9cd6697049e2f0d7))

## [4.11.3](https://github.com/zytact/GramGrab/compare/v4.11.2...v4.11.3) (2026-12-10)


### Performance Improvements

* count Watch attention 880x faster, decode history 17x faster, and relay IPC frames 10x faster ([#452](https://github.com/zytact/GramGrab/issues/452)) ([d511370](https://github.com/zytact/GramGrab/commit/d51137099baf65b2bcba53846283c501d16feee9))

## [4.11.2](https://github.com/zytact/GramGrab/compare/v4.11.1...v4.11.2) (2026-12-06)


### Bug Fixes

* stop one CLI client breaking another's command, and close three more invariant gaps ([#444](https://github.com/zytact/GramGrab/issues/444)) ([e927c5a](https://github.com/zytact/GramGrab/commit/e927c5ac9740b890fba108927ca93136ab261cf8))


### Performance Improvements

* decode IPC frames 100x+, WhatsApp chunks 8-400x, and Watch lists 6-10x faster ([#451](https://github.com/zytact/GramGrab/issues/451)) ([669ec81](https://github.com/zytact/GramGrab/commit/669ec81f8dc139f16a287a061737e1ef85345490))

## [4.11.1](https://github.com/zytact/GramGrab/compare/v4.11.0...v4.11.1) (2026-11-28)


### Bug Fixes

* **preview:** play CORP-protected CDN videos and keep silent downloads as .mp4 ([#438](https://github.com/zytact/GramGrab/issues/438)) ([a704568](https://github.com/zytact/GramGrab/commit/a7045682756afaa5ab3f40b90b2e0215a7567d15))
* **test:** rethrow rejections from the fake-clock settled helper ([fceaf90](https://github.com/zytact/GramGrab/commit/fceaf90cead6da520340b94349a8b93a740f3876))
* **test:** stop the cli-inbox frame export test failing on a slow import ([ff3c123](https://github.com/zytact/GramGrab/commit/ff3c1230437cfece324905968acdb4de0f9ef807))

## [4.11.0](https://github.com/zytact/GramGrab/compare/v4.10.0...v4.11.0) (2026-11-20)


### Features

* **verify:** drive WhatsApp capture through the real toolbar popup ([7b0d99b](https://github.com/zytact/GramGrab/commit/7b0d99b4c93a67010c52dbd1909b372e2cb73c43))
* **whatsapp:** ask before re-encoding a captured Status ([848da8d](https://github.com/zytact/GramGrab/commit/848da8d411f13346f108dd22cb897c78b878bb32))
* **whatsapp:** rotate and crop a captured Visible Status ([7e362ee](https://github.com/zytact/GramGrab/commit/7e362ee15d7c2a3f02ccd288aa38bb882ab4c8dc))
* **whatsapp:** rotate and crop a captured Visible Status ([70c42ff](https://github.com/zytact/GramGrab/commit/70c42fffe7c78140a1e181c95702f9fb924a309d)), closes [#425](https://github.com/zytact/GramGrab/issues/425)


### Bug Fixes

* **verify:** fail drive action when another popup could be driven instead ([99b89ad](https://github.com/zytact/GramGrab/commit/99b89adcc4001a8a9a96f737da5e75e5105e609f))
* **whatsapp:** lock edits during export and offer re-capture without an encoder ([90f12f9](https://github.com/zytact/GramGrab/commit/90f12f9258ed55bd25b008f1e719992be5b7e7d0))
* **whatsapp:** name an edited photo .jpg and pick the export path once ([52e26f4](https://github.com/zytact/GramGrab/commit/52e26f406979b42a1b7736a9e76c4f21e85ef546))
* **whatsapp:** revoke export URLs even when the download settled early ([9161c07](https://github.com/zytact/GramGrab/commit/9161c0741b74a32d67cae1aba9a930f3aa4dc20c))

## [4.10.0](https://github.com/zytact/GramGrab/compare/v4.9.1...v4.10.0) (2026-11-15)


### Features

* **verify:** run the verify skill from native Windows, not only WSL ([#411](https://github.com/zytact/GramGrab/issues/411)) ([f60fe68](https://github.com/zytact/GramGrab/commit/f60fe68faa01246d2dfafed2aa7287e4a2871e13))


### Bug Fixes

* **test:** let the CLI and native host IPC tests run on Windows ([87a5848](https://github.com/zytact/GramGrab/commit/87a58481723627c7a5b8f0070a9fea733aca01cd))
* **test:** listen on named pipes for IPC tests on Windows ([99d409b](https://github.com/zytact/GramGrab/commit/99d409b22a0999c030625a6efcb8dd23b14a8ec5))

## [4.9.1](https://github.com/zytact/GramGrab/compare/v4.9.0...v4.9.1) (2026-11-14)


### Bug Fixes

* **verify:** let each worktree run its own WSL verify session ([#402](https://github.com/zytact/GramGrab/issues/402)) ([da49b25](https://github.com/zytact/GramGrab/commit/da49b25342342f820c3ea21f02189c2a9d11f42d))


### Performance Improvements

* **popup:** read video duration from the blob instead of a stored base64 data URL ([#405](https://github.com/zytact/GramGrab/issues/405)) ([c32da2a](https://github.com/zytact/GramGrab/commit/c32da2abc01d27e3199acfc6b86250be33c56511))

## [4.9.0](https://github.com/zytact/GramGrab/compare/v4.8.1...v4.9.0) (2026-11-11)


### Features

* **watch:** move, edit, or delete any Watch, whichever login owns it ([#398](https://github.com/zytact/GramGrab/issues/398)) ([62418d4](https://github.com/zytact/GramGrab/commit/62418d4c9b4ca3c190796b09c23bb1679a2201d2))


### Bug Fixes

* **cli:** stop retrying a refusing native host every second ([#395](https://github.com/zytact/GramGrab/issues/395)) ([cb60cad](https://github.com/zytact/GramGrab/commit/cb60cade12ccdefe62762fd899dbdad9f0f9fec2))

## [4.8.1](https://github.com/zytact/GramGrab/compare/v4.8.0...v4.8.1) (2026-11-11)


### Bug Fixes

* **history:** keep history list working when a stored entry has odd values ([#381](https://github.com/zytact/GramGrab/issues/381)) ([3c6230c](https://github.com/zytact/GramGrab/commit/3c6230cd5266ac2deb808a7df080b935e5a14914))


### Performance Improvements

* **cli:** resolve history re-downloads once and keep one runner per command ([#390](https://github.com/zytact/GramGrab/issues/390)) ([39aadef](https://github.com/zytact/GramGrab/commit/39aadef03103ac30571b80a2c3c94c6d7bd4c1d4))
* **instagram:** read the LSD token once per request, not once per retry ([#382](https://github.com/zytact/GramGrab/issues/382)) ([981cc3e](https://github.com/zytact/GramGrab/commit/981cc3e694ab7d0ca4aa5fdbf8fc6acdf6a7a3de))
* **popup:** load mediabunny on demand and cut the popup's upfront JS by 43% ([#389](https://github.com/zytact/GramGrab/issues/389)) ([6cbbe3d](https://github.com/zytact/GramGrab/commit/6cbbe3d75b3df4c4d5b2ef8fa2b7fb257a5fb294))
* **watch:** stop re-encoding the Watch store on every read and batch page rereads ([#384](https://github.com/zytact/GramGrab/issues/384)) ([6268492](https://github.com/zytact/GramGrab/commit/6268492783a25cbe1917798ddb204bdab65b609f))
* **whatsapp:** copy each captured chunk once instead of four times ([#394](https://github.com/zytact/GramGrab/issues/394)) ([6c0cd11](https://github.com/zytact/GramGrab/commit/6c0cd111c04cba6b9420454c82deacac84b40452))

## [4.8.0](https://github.com/zytact/GramGrab/compare/v4.7.2...v4.8.0) (2026-11-08)


### Features

* **watch:** show how long Watch hold banners have left ([#375](https://github.com/zytact/GramGrab/issues/375)) ([89261d0](https://github.com/zytact/GramGrab/commit/89261d0e571df11a939ffce79833a86e4bfbc639))


### Bug Fixes

* **history:** stop Avatar re-download from saving a newer picture ([#376](https://github.com/zytact/GramGrab/issues/376)) ([2e217a1](https://github.com/zytact/GramGrab/commit/2e217a1fbee7e4fd7f1fb13b3c7f19cfe2ec09a4))

## [4.7.2](https://github.com/zytact/GramGrab/compare/v4.7.1...v4.7.2) (2026-11-06)


### Bug Fixes

* **watch:** keep inbox removals when the tab closes before Undo expires ([#371](https://github.com/zytact/GramGrab/issues/371)) ([0c252b8](https://github.com/zytact/GramGrab/commit/0c252b80bf4c3f6cfb3eaad850f309670535ae53))

## [4.7.1](https://github.com/zytact/GramGrab/compare/v4.7.0...v4.7.1) (2026-11-04)


### Bug Fixes

* **watch:** get Posts checks working again by moving the profile lookup to /api/graphql ([#368](https://github.com/zytact/GramGrab/issues/368)) ([2a2937e](https://github.com/zytact/GramGrab/commit/2a2937e0c0f43686f3a63e253c25fc8c32413535))

## [4.7.0](https://github.com/zytact/GramGrab/compare/v4.6.3...v4.7.0) (2026-11-02)


### Features

* **watch:** download inbox entries in one click, with thumbnails on every row ([#363](https://github.com/zytact/GramGrab/issues/363)) ([05f1342](https://github.com/zytact/GramGrab/commit/05f13421750c2e6da1e83598322cabb58c04704a))
* **watch:** drop the Found tab and stop filters from hiding selected entries ([#366](https://github.com/zytact/GramGrab/issues/366)) ([a29cd45](https://github.com/zytact/GramGrab/commit/a29cd45557ae46d4b0204f01c171456cd782b53b))
* **watch:** select across Watches, edit only when you want to, and undo removals in the inbox ([#365](https://github.com/zytact/GramGrab/issues/365)) ([e2f3b21](https://github.com/zytact/GramGrab/commit/e2f3b2111250b56ffc50266507047ae6a664d25c))

## [4.6.3](https://github.com/zytact/GramGrab/compare/v4.6.2...v4.6.3) (2026-11-01)


### Performance Improvements

* **watch:** open the Watches page instantly and stop re-checking sign-in on every action ([#361](https://github.com/zytact/GramGrab/issues/361)) ([92b0661](https://github.com/zytact/GramGrab/commit/92b0661eada14a07d644907bd6df472dca405b69))

## [4.6.2](https://github.com/zytact/GramGrab/compare/v4.6.1...v4.6.2) (2026-10-31)


### Bug Fixes

* **instagram:** get Stories and Highlights working again after Instagram retired their query ([#358](https://github.com/zytact/GramGrab/issues/358)) ([3d8a718](https://github.com/zytact/GramGrab/commit/3d8a7188705482165eef8e1a886206ef1a6023a4))

## [4.6.1](https://github.com/zytact/GramGrab/compare/v4.6.0...v4.6.1) (2026-10-31)


### Bug Fixes

* **watch:** unpause Watches by reading the signed-in viewer from Instagram's home page ([#355](https://github.com/zytact/GramGrab/issues/355)) ([d3739c0](https://github.com/zytact/GramGrab/commit/d3739c0fa2eaaab8ebbba78f6cc26969fd985ece))

## [4.6.0](https://github.com/zytact/GramGrab/compare/v4.5.0...v4.6.0) (2026-10-29)


### Features

* **watch:** filter All inbox by account and media type, and search the Watch list ([#353](https://github.com/zytact/GramGrab/issues/353)) ([741f108](https://github.com/zytact/GramGrab/commit/741f108ff46a3d5b4f7918252aba52947159bef2))
* **watch:** show save progress and errors next to each Watch setting ([#352](https://github.com/zytact/GramGrab/issues/352)) ([e9493f1](https://github.com/zytact/GramGrab/commit/e9493f1669ceb686abcec793dac54e33dd14742a))


### Bug Fixes

* **export:** finish Frame exports from the Watch inbox and CLI in a hidden runner window ([#351](https://github.com/zytact/GramGrab/issues/351)) ([eab095f](https://github.com/zytact/GramGrab/commit/eab095f577423c0b99ce519c1febdc2c7fcd40e0))
* **test:** stop the hourly-cap Watches test from racing the real clock ([#349](https://github.com/zytact/GramGrab/issues/349)) ([f0e6d4f](https://github.com/zytact/GramGrab/commit/f0e6d4f9e673213361ed53bb41e4184fd4825df3))

## [4.5.0](https://github.com/zytact/GramGrab/compare/v4.4.0...v4.5.0) (2026-10-28)


### Features

* **watch:** give the Watch list the whole sidebar with one compact Logins control ([#345](https://github.com/zytact/GramGrab/issues/345)) ([3d56729](https://github.com/zytact/GramGrab/commit/3d567297cb8e8d6255a8521e9a2baf825f278b9d))

## [4.4.0](https://github.com/zytact/GramGrab/compare/v4.3.0...v4.4.0) (2026-10-26)


### Features

* **watch:** show both logins' Watches on one page and pick the owner when adding ([#343](https://github.com/zytact/GramGrab/issues/343)) ([fa1adce](https://github.com/zytact/GramGrab/commit/fa1adcecb98a623fce2b619b90f9a5591cee3ddf))


### Bug Fixes

* **watch:** crop in the Watches inbox, and let Avatars rotate and crop ([#337](https://github.com/zytact/GramGrab/issues/337)) ([b6ce329](https://github.com/zytact/GramGrab/commit/b6ce32986602c0bce0d50c00a554a2d8afc24851))

## [4.3.0](https://github.com/zytact/GramGrab/compare/v4.2.1...v4.3.0) (2026-10-25)


### Features

* **export:** crop exported video frames ([#324](https://github.com/zytact/GramGrab/issues/324)) ([13ba656](https://github.com/zytact/GramGrab/commit/13ba656f8b03939b6e12c19099fba78efff2d7f2))
* **export:** crop images, with crop in plans and history on protocol 6 ([#322](https://github.com/zytact/GramGrab/issues/322)) ([fa4623d](https://github.com/zytact/GramGrab/commit/fa4623d2028b7913c8c2446e60ef9a2f2c213c10))
* **export:** crop videos through the re-encode path ([#325](https://github.com/zytact/GramGrab/issues/325)) ([b490c4e](https://github.com/zytact/GramGrab/commit/b490c4e8b77591f310d75df25411a457854b5b96))
* **popup:** find second-login linking from the popup ([#328](https://github.com/zytact/GramGrab/issues/328)) ([9a2e76b](https://github.com/zytact/GramGrab/commit/9a2e76b2cb778febb079ad55ccb5aa98d412fc9b))
* **workspace:** crop images with a selector and aspect presets ([#323](https://github.com/zytact/GramGrab/issues/323)) ([50af87f](https://github.com/zytact/GramGrab/commit/50af87f9bc40ec1f75439edd464361482768ff07))


### Bug Fixes

* **watch:** say whether the Incognito window is missing or just signed out when linking ([#327](https://github.com/zytact/GramGrab/issues/327)) ([19148db](https://github.com/zytact/GramGrab/commit/19148db5ca227417b211db56030b5d3bfa59a6ae))

## [4.2.1](https://github.com/zytact/GramGrab/compare/v4.2.0...v4.2.1) (2026-10-23)


### Bug Fixes

* **watch:** keep long usernames inside their containers ([#320](https://github.com/zytact/GramGrab/issues/320)) ([3a006e3](https://github.com/zytact/GramGrab/commit/3a006e32bafcd3bfe3a27ac28442497fe1ac7acb))

## [4.2.0](https://github.com/zytact/GramGrab/compare/v4.1.1...v4.2.0) (2026-10-20)


### Features

* **instagram:** watch and fetch as a second Instagram login from one profile (Beta) ([#312](https://github.com/zytact/GramGrab/issues/312)) ([6eb17c1](https://github.com/zytact/GramGrab/commit/6eb17c17a85ac77450e5ea447f105f9f6d259bb7))

## [4.1.1](https://github.com/zytact/GramGrab/compare/v4.1.0...v4.1.1) (2026-10-20)


### Bug Fixes

* **instagram:** make profiles, Stories and Watch Posts checks work again ([#314](https://github.com/zytact/GramGrab/issues/314)) ([4ad653c](https://github.com/zytact/GramGrab/commit/4ad653ce9ac7106df45290b06d96809e4f56677a))

## [4.1.0](https://github.com/zytact/GramGrab/compare/v4.0.0...v4.1.0) (2026-10-18)


### Features

* **watch:** stop Watches from re-surfacing media you already fetched ([#310](https://github.com/zytact/GramGrab/issues/310)) ([14b45c7](https://github.com/zytact/GramGrab/commit/14b45c74f2bd79636eb21a971606a85d163715b4))

## [4.0.0](https://github.com/zytact/GramGrab/compare/v3.3.3...v4.0.0) (2026-10-16)


### ⚠ BREAKING CHANGES

* **watch:** open Found and Inbox entries on Instagram ([#306](https://github.com/zytact/GramGrab/issues/306))

### Features

* **watch:** open Found and Inbox entries on Instagram ([#306](https://github.com/zytact/GramGrab/issues/306)) ([a53154e](https://github.com/zytact/GramGrab/commit/a53154eeef0104142e43c2708ce85246b131cb2f))


### Bug Fixes

* **watch:** clear a stale format-changed problem soon after GramGrab updates ([#304](https://github.com/zytact/GramGrab/issues/304)) ([07c015c](https://github.com/zytact/GramGrab/commit/07c015c2483299674b866bf584b2d6342bfa97f3))

## [3.3.3](https://github.com/zytact/GramGrab/compare/v3.3.2...v3.3.3) (2026-10-15)


### Bug Fixes

* **instagram:** fetch profiles and Stories again without the retired username lookups ([#302](https://github.com/zytact/GramGrab/issues/302)) ([dbc1219](https://github.com/zytact/GramGrab/commit/dbc1219fecf64643e46153e1563dcef10a64ce61))

## [3.3.2](https://github.com/zytact/GramGrab/compare/v3.3.1...v3.3.2) (2026-10-15)


### Bug Fixes

* **instagram:** load Instants again from the mobile GraphQL host ([#297](https://github.com/zytact/GramGrab/issues/297)) ([8d3c990](https://github.com/zytact/GramGrab/commit/8d3c990f7b0620a294aae7ef88afed45ee161696))

## [3.3.1](https://github.com/zytact/GramGrab/compare/v3.3.0...v3.3.1) (2026-10-14)


### Bug Fixes

* **instagram:** stop telling signed-in people to sign in on a profile URL ([#291](https://github.com/zytact/GramGrab/issues/291)) ([2b7ae8e](https://github.com/zytact/GramGrab/commit/2b7ae8ef881f572965a529275201a248ff87db53))

## [3.3.0](https://github.com/zytact/GramGrab/compare/v3.2.1...v3.3.0) (2026-10-12)


### Features

* **watches:** move Watches between installs with export and import ([#287](https://github.com/zytact/GramGrab/issues/287)) ([bd5582d](https://github.com/zytact/GramGrab/commit/bd5582d51498185c3b5109249c254413e7d5dffb))

## [3.2.1](https://github.com/zytact/GramGrab/compare/v3.2.0...v3.2.1) (2026-10-11)


### Bug Fixes

* **watch:** stop blaming Instagram's format when one Posts answer is bad ([#284](https://github.com/zytact/GramGrab/issues/284)) ([2c2f3da](https://github.com/zytact/GramGrab/commit/2c2f3da25e393e31c841eec441acd61448ced188))

## [3.2.0](https://github.com/zytact/GramGrab/compare/v3.1.1...v3.2.0) (2026-10-09)


### Features

* **watches:** open a Watch on its Inbox tab ([#277](https://github.com/zytact/GramGrab/issues/277)) ([ab7fa2d](https://github.com/zytact/GramGrab/commit/ab7fa2d75b86fc407a36c9b5749fdd579dfd119d))


### Bug Fixes

* **watch:** drop an open Watches page to sign-in when the CLI finds the login gone ([#279](https://github.com/zytact/GramGrab/issues/279)) ([f77b14a](https://github.com/zytact/GramGrab/commit/f77b14af211324157a88d2894f8d3283eb31f696))
* **watches:** keep Check now in place when its status line appears ([#280](https://github.com/zytact/GramGrab/issues/280)) ([752068f](https://github.com/zytact/GramGrab/commit/752068fb31c0b07b20f74dce44c5004575e9fc69))
* **watches:** line up the media controls on fetched Inbox items ([#281](https://github.com/zytact/GramGrab/issues/281)) ([7374a41](https://github.com/zytact/GramGrab/commit/7374a4164e3b0d745b6bc331205c55f168b31b03))

## [3.1.1](https://github.com/zytact/GramGrab/compare/v3.1.0...v3.1.1) (2026-10-09)


### Bug Fixes

* **watches:** make the sidebar heading readable at 5.4:1 contrast ([#275](https://github.com/zytact/GramGrab/issues/275)) ([0ce4ddd](https://github.com/zytact/GramGrab/commit/0ce4ddd580254fb0dbc711b8d64fc8096259758a))
* **watch:** keep Add Watch and the header in view with long Watch lists ([#273](https://github.com/zytact/GramGrab/issues/273)) ([3efe407](https://github.com/zytact/GramGrab/commit/3efe4079f2fbad72f561bdf897cb9209b76b564b))

## [3.1.0](https://github.com/zytact/GramGrab/compare/v3.0.0...v3.1.0) (2026-10-08)


### Features

* link Watch profiles and fix History decoding ([#265](https://github.com/zytact/GramGrab/issues/265)) ([4358b09](https://github.com/zytact/GramGrab/commit/4358b09c5c2c543d94ec24624b304bc931a14a40))
* **stories:** show when stories expire ([#266](https://github.com/zytact/GramGrab/issues/266)) ([0524448](https://github.com/zytact/GramGrab/commit/05244489939069b402fb0b08170155c5154b5be0))
* **watches:** clear inboxes in one action with bulk select and remove ([#271](https://github.com/zytact/GramGrab/issues/271)) ([71031a7](https://github.com/zytact/GramGrab/commit/71031a7fccf683ae275d6f0639407b5e239fe249))


### Bug Fixes

* **watch:** explain avatar placeholders ([#269](https://github.com/zytact/GramGrab/issues/269)) ([858ce74](https://github.com/zytact/GramGrab/commit/858ce746f34edf4e4ac8e07e0d5a482f758d8b62))
* **watch:** use cached avatars in notifications ([#270](https://github.com/zytact/GramGrab/issues/270)) ([91f334d](https://github.com/zytact/GramGrab/commit/91f334da7eb51628bf6f0bb1d236432fd897aed0))

## [3.0.0](https://github.com/zytact/GramGrab/compare/v2.0.4...v3.0.0) (2026-10-08)


### ⚠ BREAKING CHANGES

* **watch:** show when the hourly request cap holds checks ([#259](https://github.com/zytact/GramGrab/issues/259))

### Features

* **watch:** preview recorded inbox media ([#260](https://github.com/zytact/GramGrab/issues/260)) ([11f6896](https://github.com/zytact/GramGrab/commit/11f6896bfd7fd3c3144b4a1b673ceb3c075e7863))
* **watch:** show Avatars beside the login and Watches ([#257](https://github.com/zytact/GramGrab/issues/257)) ([0e226b2](https://github.com/zytact/GramGrab/commit/0e226b244ab49f46633ac5ac4bcd1c5bc742d5f6))


### Bug Fixes

* **watch:** show when the hourly request cap holds checks ([#259](https://github.com/zytact/GramGrab/issues/259)) ([98749ef](https://github.com/zytact/GramGrab/commit/98749ef13dcb4fbbb0c5dcd77dcfb58b194e41cc))

## [2.0.4](https://github.com/zytact/GramGrab/compare/v2.0.3...v2.0.4) (2026-10-07)


### Bug Fixes

* **watch:** refresh open Watches state and verify the login on return ([#252](https://github.com/zytact/GramGrab/issues/252)) ([e790ec7](https://github.com/zytact/GramGrab/commit/e790ec73aa1e901fd260adf155e10283c63d6f7a))

## [2.0.3](https://github.com/zytact/GramGrab/compare/v2.0.2...v2.0.3) (2026-10-06)


### Bug Fixes

* **watch:** keep Check now state across navigation and show what it found ([#245](https://github.com/zytact/GramGrab/issues/245)) ([ab7937e](https://github.com/zytact/GramGrab/commit/ab7937ec0ff4e83aa80253d54195c4e378014323))

## [2.0.2](https://github.com/zytact/GramGrab/compare/v2.0.1...v2.0.2) (2026-10-06)


### Bug Fixes

* **watch:** make Posts Watches work on grids with collabs and pinned Posts ([#243](https://github.com/zytact/GramGrab/issues/243)) ([172f287](https://github.com/zytact/GramGrab/commit/172f28744dc48f35437c4539dea83afbe3c01ab6))

## [2.0.1](https://github.com/zytact/GramGrab/compare/v2.0.0...v2.0.1) (2026-10-06)


### Bug Fixes

* **watch:** make Story Watches work again for accounts without active Stories ([#240](https://github.com/zytact/GramGrab/issues/240)) ([4d945e2](https://github.com/zytact/GramGrab/commit/4d945e2208aa447f3d56fa8257edca204237b625))
* **watch:** stop the person's own 429s from pausing all Watches ([#241](https://github.com/zytact/GramGrab/issues/241)) ([6eef1a0](https://github.com/zytact/GramGrab/commit/6eef1a0128105d8e574010674752b7161d29d572))

## [2.0.0](https://github.com/zytact/GramGrab/compare/v1.1.0...v2.0.0) (2026-10-06)


### ⚠ BREAKING CHANGES

* **cli:** the extension, CLI, and native host now speak protocol version 2 and reject other versions with PROTOCOL_VERSION_UNSUPPORTED. Update all three together.

### Features

* **cli:** manage Watches from the terminal over protocol version 2 ([#224](https://github.com/zytact/GramGrab/issues/224)) ([7ea45a8](https://github.com/zytact/GramGrab/commit/7ea45a8ed04b2a433be4bce50ab8a9f0bc0bd697))
* **cli:** mention a newer release once a day ([#180](https://github.com/zytact/GramGrab/issues/180)) ([f5d1bef](https://github.com/zytact/GramGrab/commit/f5d1bef4f0d894f6db19ae64360189da9e91af9f))
* **watch:** check Stories and collect discoveries into the Watch inbox ([#225](https://github.com/zytact/GramGrab/issues/225)) ([a73b5d9](https://github.com/zytact/GramGrab/commit/a73b5d953a905e566275aa986327127f200a9054))
* **watch:** discover Avatar changes by picture identity ([#229](https://github.com/zytact/GramGrab/issues/229)) ([b21e053](https://github.com/zytact/GramGrab/commit/b21e0534885f8d9ee2c77614a056d15a0d944c07))
* **watch:** discover Instants from the shared feed ([#228](https://github.com/zytact/GramGrab/issues/228)) ([4c63345](https://github.com/zytact/GramGrab/commit/4c6334511e2ce642db3e47e61d63ec04b4829396))
* **watch:** discover Posts, Reels, and Sidecars across paced pages ([#227](https://github.com/zytact/GramGrab/issues/227)) ([319d99e](https://github.com/zytact/GramGrab/commit/319d99e396e5eff316bf9bcece29054861d6a2b8))
* **watch:** download originals and recover individual actions ([#233](https://github.com/zytact/GramGrab/issues/233)) ([2e6a0de](https://github.com/zytact/GramGrab/commit/2e6a0de9dc4590916275be7b12c462396b3e5a3d))
* **watch:** export exact Watch inbox media as Original ([#232](https://github.com/zytact/GramGrab/issues/232)) ([4b1ca27](https://github.com/zytact/GramGrab/commit/4b1ca27900013235a438beb4862045a7193fc90b))
* **watch:** export inbox media with frozen processing choices ([#234](https://github.com/zytact/GramGrab/issues/234)) ([97a31d8](https://github.com/zytact/GramGrab/commit/97a31d8ed99cdd8907ea8cae415ae05654b38eca))
* **watch:** manage attention and inbox through the CLI ([#236](https://github.com/zytact/GramGrab/issues/236)) ([38f4e18](https://github.com/zytact/GramGrab/commit/38f4e18e59335b7d7a76ec430036678036668f74))
* **watch:** manage owner-bound Watches from a Beta options page ([#223](https://github.com/zytact/GramGrab/issues/223)) ([a53ddc8](https://github.com/zytact/GramGrab/commit/a53ddc86272c66df1128ca1ac0359c2cfaae138e))
* **watch:** notify about Watch discoveries and failures ([#230](https://github.com/zytact/GramGrab/issues/230)) ([36ed181](https://github.com/zytact/GramGrab/commit/36ed181d02d588629cbe31b28dddad84a94a9c58))
* **watch:** run durable checks through the CLI ([#235](https://github.com/zytact/GramGrab/issues/235)) ([0e00b4b](https://github.com/zytact/GramGrab/commit/0e00b4b7bd73b2b351f3da34b3ac2d87a931ec06))
* **watch:** schedule paced Watch rounds and recover them after restarts ([#226](https://github.com/zytact/GramGrab/issues/226)) ([f8ab41e](https://github.com/zytact/GramGrab/commit/f8ab41ead17e9973b5cb37031836ad832a6b9ea3))


### Bug Fixes

* **instagram:** resolve posts from private accounts ([#203](https://github.com/zytact/GramGrab/issues/203)) ([71be3f8](https://github.com/zytact/GramGrab/commit/71be3f82c08437eb5131291a56f790809e2b7280))

## [1.1.0](https://github.com/zytact/GramGrab/compare/v1.0.1...v1.1.0) (2026-09-30)


### Features

* **cli:** install and update the CLI with one command ([#175](https://github.com/zytact/GramGrab/issues/175)) ([3bbfad4](https://github.com/zytact/GramGrab/commit/3bbfad4ed5974e56dca23039ee5611f98c7a672e))
* **extension:** update installed releases from GitHub releases ([#174](https://github.com/zytact/GramGrab/issues/174)) ([417ec0f](https://github.com/zytact/GramGrab/commit/417ec0fcdbdb9265005b6900ea7d6c77c44c00c1))
