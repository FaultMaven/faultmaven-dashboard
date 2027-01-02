---
paths:
  - "src/pages/CaseListPage.tsx"
  - "src/pages/CaseDetailPage.tsx"
  - "src/pages/InvestigatePage.tsx"
  - "src/pages/AdminCaseListPage.tsx"
  - "src/pages/AdminCaseContentPage.tsx"
  - "src/components/Case*.tsx"
  - "src/components/ArchivedCase.tsx"
  - "src/components/ConversationDock.tsx"
  - "src/components/TranscriptView.tsx"
  - "src/components/AdminCaseMetadataTable.tsx"
  - "src/components/BreakGlassRequestDialog.tsx"
  - "src/components/ReportTab.tsx"
  - "src/components/IssueTab.tsx"
  - "src/hooks/useCaseList.ts"
  - "src/hooks/useDockFits.ts"
  - "src/lib/cases/**"
  - "src/lib/breakGlass/**"
  - "src/types/cases.ts"
  - "src/test/pages/*Case*.test.tsx"
  - "src/test/pages/adminCasesRoute.test.tsx"
  - "src/test/components/Case*.test.tsx"
  - "src/test/components/TranscriptView.test.tsx"
  - "src/test/components/RecordTranscript.test.tsx"
  - "src/test/components/IssueTab.test.tsx"
  - "src/test/components/BreakGlassRequestDialog.test.tsx"
  - "src/test/lib/cases/**"
  - "src/test/lib/messageAttribution.test.tsx"
  - "src/test/hooks/useCaseList.test.ts"
  - "src/test/support/caseConversationLayout.ts"
  - "src/test/support/caseDateColumn.tsx"
  - "src/test/copilot/noPanelOnReadOnlyTranscript.test.tsx"
---

# Cases: list, detail, conversation surface, operator views

The one rule most likely to be broken from outside this area — where a case's
conversation renders — is stated in the root `CLAUDE.md`. This file carries the
rest.

## CaseListPage (`/cases`)

Paginated case table with state / team / creation-date / search filters. Search
matches title and case ID via `POST /cases/search`. Renders rows via the shared
`CaseTable` component.

- **Table cards scroll sideways, they never clip** (#220, #222, #228). Every
  `<table>` under `src/` is `CaseTable`, `AdminCaseMetadataTable` or
  `UserTable`, and each one's card keeps `overflow-hidden` (the header band
  stays inside its rounded corners) with ONLY the `<table>` inside an inner
  `overflow-x-auto` div; the loading and empty states are not tables and stay
  outside it. A card that only clips cuts off the right-hand columns and row
  actions (Open content, Deactivate) with no way to reach them, and the page's
  max-width container clips a wide table even on a wide window. A new table
  follows the same shape. Bound by `src/test/components/CaseTable.test.tsx`,
  `src/test/pages/AdminCaseListPage.test.tsx`,
  `src/test/components/UserTable.test.tsx` and, for `UserTable`'s card (which
  lives on the page), `src/test/pages/UserManagementPage.test.tsx`.
- **Every case the user can READ** (ADR-020 D8): their own and those shared
  with their teams. `listCases` sends no `access` (the server's default is
  `read`) and `searchCases` writes `access: 'read'` out. `access=write` — the
  cases the caller drives — is the extension's list, never this one.
- **Creator and Driver columns** (ADR-020 D5) on every row, by display name
  (`creator_display_name` / `driver_display_name`), falling back to a short id
  (`SHORT_ID_LENGTH`, whole id on hover) only when the name is absent, and a
  spoken "Unknown" for a driver sent as `null`. A pre-13.2.0 core sends no
  driver key at all, and its rows name the creator as driver. They replaced the
  operator list's raw-`user_id` Owner column on the same component path
  (`view: "full"` only — the operator's copyable id is on the metadata table,
  see AdminCaseListPage).

- **The creation-date range bounds `created_at` with `created_after` /
  `created_before`** (contract 3.8.0, faultmaven#1409), and those are
  **instants, not calendar days** — the server cannot know which day
  `2026-09-14` meant, so it does not guess. `src/lib/cases/dateRange.ts`
  resolves the picked day **in the viewer's own timezone** and `listCases` is
  the only caller, so the conversion happens once. The window is **half-open**,
  `[created_after, created_before)`: the upper bound is the NEXT day's first
  instant, never 23:59:59.999 — `created_at` keeps microseconds while
  `toISOString` stops at milliseconds, so an inclusive bound drops a case
  created at 23:59:59.9997. An **inverted** range is a 422 from the server,
  not an empty list.
- **The date inputs are disabled during a text search**: `POST /cases/search`
  accepts no date bounds, and a control that is accepted and silently dropped is
  exactly what #51 was — the same rule `stateOnly` follows for the admin view.
  **The state chips are NOT** disabled, as of contract 3.9.0 (#166): the server
  applies `state` in the same query as the text search, so the two compose and
  the `limit` returns 100 matches *in that state* rather than 100 matches
  thinned afterwards. One control travels, the other has no field to travel in.
- ‼ `searchCases` builds its body as the generated `CaseSearchRequest` with the
  optional keys **written out**, never conditionally spread: TypeScript does not
  excess-property-check a spread operand, so `...(state && { state })` compiles
  clean against a contract with no such field and the binding becomes
  decoration (measured both ways). `JSON.stringify` drops `undefined`, so the
  wire bytes are identical and only the compiler can tell them apart.
- **It does NOT redirect.** An empty-list redirect to `/investigate` keyed on
  the rows in hand made `/cases` unreachable for a person with no cases, and
  bounced anyone who merely paged past the end or cleared a filter —
  `cases.length` cannot tell those apart. The first-run question is asked once,
  at sign-in, by `resolvePostSignInLanding` (ADR-016 D6). The page renders an
  ordinary empty state and offers the panel rather than jumping to it.
- **Which empty state** needs **both** `total_count === 0` **and** no active
  filter. Each alone gets a real case wrong: every predicate sits in the same
  WHERE clause as the COUNT, so a filtered-to-nothing list reports zero and
  "No cases yet." would greet an account with forty cases; and with no filters
  set, paging past the end is empty while the account is full, which only
  `total_count` distinguishes.

### The date column follows the creation-date filter (#155)

The table shows ONE date. `src/lib/cases/dateColumn.ts` resolves which date to
show and `CaseListPage` hands the answer to `CaseTable` whole, the way
`CaseTabs` takes its layout: **one value carries both the field and the header
label**, so a `Created` header over a `last_activity_at` cell is not a state the
component can reach. `dateColumn` is **required** (no default) — a silent default
re-opened #155 by omission for the next caller.

Two things decide it, and getting either wrong puts a `Created` header over an
unfiltered list:

- **A bound that RESOLVES, not a string that looks like a date.** The resolver
  calls the same `startOfLocalDay` / `exclusiveEndOfLocalDay` that `listCases`
  sends with, because both return `undefined` for a day `dateRange.ts` rejects
  and no bound is then sent. Reachable: a date input reports `0002-09-14`,
  `0020-09-14`, `0202-09-14`… as the year is typed. Measured — `0002-…` and a
  5-digit year resolve to nothing, `0202-…` is a real bound, and `9999-12-31`
  resolves an END in Auckland/Kolkata but not in UTC/LA, so only the resolution
  can answer. Either resolved bound alone counts; a **search suspends both**
  (`POST /cases/search` sends no dates while `CaseFiltersBar` KEEPS the range).
- **`appliedFilters`, not `filters`.** The column describes the rows in hand, so
  it is computed from what fetched them — `useCaseList` publishes the filters of
  the LAST RESPONSE (and derives `searchMode` from them rather than tracking a
  second copy). They come apart whenever a request fails and the previous rows
  stay: an inverted range 422s, `cases` still holds the unfiltered page, and the
  empty-state branch needs `!error` — so reading `filters` headed stale rows
  `Created`.

A `role="status"` line names the column. The NODE is always rendered (a live
region inserted with content already in it is the case AT handles least
consistently); the SENTENCE only while there are rows, keyed on rows rather than
`!loading` so a refetch does not re-announce on every page change. The operator
list is `stateOnly` and states `LAST_ACTIVITY_COLUMN`, so it can never swap.

## InvestigatePage (`/investigate`)

Inside `ProtectedRoute` and `ChatSurfaceRoute`, and a top-level **`New Case`**
nav item (ADR-018 D2/D5) — before that it was reachable only by redirect, so an
account with one case could never get back to it. Mounts the built-in Copilot
panel with no case seeded. This is the surface that makes the Dashboard able to
RUN a case rather than only review one (ADR-016 D1), and the permanent one for
everybody who never gets a side panel (Firefox, managed browsers, self-hosted).

## CaseDetailPage (`/cases/:caseId`)

Case header (title, description, state badge, stage cell when investigating,
case ID, created date, creator, driver) + tabbed content + resolution notes
(terminal cases only).
**Export to Markdown** (ADR-018 D2), for a finished case that is not archived, is
a read-only, client-side download: `fetchCaseMarkdown` (`src/lib/cases/exportMarkdown.ts`) builds the
record and the page hands it to the browser as a `text/markdown` Blob — no
state change on the server. Text from the case never goes in raw
(`src/lib/cases/embedInMarkdown.ts`, #313): a user's message is `typed`, other
Markdown `quoted`, an extract `verbatim`, a heading or list item `oneLine`, so
none of it can change how the rest of the record renders.

- **ReportTab**: view-only display of auto-generated terminal summaries
  (resolution or closure), markdown-rendered, with download. No manual generate.
  Core also reports the case's runbook drafts (`report_type: "runbook"` rows);
  they render as a banner, never a tab. The banner's **Open in KB** link
  (`/kb?tab=drafts&case=<id>`) is the CREATOR's only (`viewerIsCreator`): a
  case's draft lands in the creator's personal KB (ADR-020 D6) and the Drafts
  list holds the viewer's own drafts and global ones (a case's draft is never
  global), so for anyone else the link opened a list that can never contain
  it (#262). They are told it is in the case creator's Knowledge
  Base, as core's chat notice tells every reader (faultmaven#1947). Bound by
  `src/test/pages/CaseDetailRunbookBanner.test.tsx`.
- **IssueTab**: structured view of the investigation outcome (problem,
  milestones, root cause, solutions, resolution notes). Shown for all cases.
- **HypothesesTab** (inline in `CaseTabs.tsx`): renders `active_hypotheses` from
  `GET /cases/{id}/ui` for INVESTIGATING cases — status symbol, likelihood %,
  evidence count, statement. For terminal cases the `/ui` endpoint does not
  surface hypothesis details; falls back to a count-only note.
- **EvidenceTab** (inline in `CaseTabs.tsx`): evidence-first list backed by
  `GET /cases/{id}/evidence` (full `EvidenceDetails[]` in one round-trip). Each
  row shows category badge · summary · source filename · turn · linked-hypothesis
  count; expands to the verbatim `extract`, optional analysis, and related
  hypotheses with stance badges (SUPPORTS / REFUTES / NEUTRAL). A footer toggle
  switches to the file view (`GET /cases/{id}/uploaded-files` + per-file
  detail) for the "did my upload get processed?" question.
- **CaseTabs**: Transcript, Issue, Report, Hypotheses, Evidence. Hypotheses is
  conditional on `hypothesis_count > 0`; Transcript is hidden only while the
  dock is showing the conversation. The active tab falls back to the FIRST
  VISIBLE tab, not the literal `transcript`. All markdown is rendered via
  react-markdown with external links opening in new tabs.
- **Tabs that read for themselves follow the case's revision** (#206):
  Evidence, the file view and an expanded file's detail, Hypotheses, the
  read-only Transcript (`useCaseRead` in `CaseTabs.tsx`) and the Issue tab's
  judged statement re-read when `caseDetail.updated_at` moves — which the page's
  quiet re-read after a docked turn delivers. `updated_at`, not `current_turn`:
  the core stamps it on EVERY save of the case (a turn, uploads included, but
  also a close or a reclassification, which advance no turn); a hand-off moves
  only `version`, so it costs no re-read. Keyed on the primitive, never the
  object. Only a case's FIRST read shows "Loading…"; a revision read is quiet
  (rows and expansions stay), a failed one keeps the rows AND says so in one
  quiet line (`StaleNote`, `role="status"`: "Couldn't refresh — this may be out
  of date.", cleared by the next successful read; no retry button, the next
  revision retries), a superseded one is dropped, and what is held is keyed by
  case so nothing read for one case shows under another — defence only, since
  the page unmounts the tabs on a case change. The hidden read-only Transcript follows the
  revision only while it is the ACTIVE tab (`transcriptAt` in `CaseTabs`,
  adjusted during render like `chosen`; a record not mounted at all follows at
  once) and catches up with one re-read when shown again, its old rows under an
  "Updating…" line until the new ones land: it stays mounted behind the other tabs and
  `getCaseMessages` pages at 100 a request, so following from behind Evidence
  cost a whole transcript download per turn. A SUCCESSFUL statement read with
  an empty `problem_statement` clears the judged statement (the tab falls back
  to `description`); only a failed one keeps it, under the same `StaleNote`. Bound by
  `src/test/components/CaseTabsRevision.test.tsx` and
  `src/test/components/IssueTab.test.tsx`.

### The runbook switches (contract 19.14.0)

A case says whether its investigation uses runbooks (`use_runbooks`) and whether
that includes the built-in ones (`use_builtin_runbooks`). `CaseRunbookField`, in
the meta row, shows every reader one line (`runbookUseLabel`).

- **Never "your" on a case.** The investigation searches what the case's DRIVER
  can read, and most readers of a shared case are not its driver. "Your" is right
  only in the account menu (`RunbookDefaults`: what the account's new cases start
  with).
- "Change" is the driver's, on an open case that is not being deleted. A core
  without the two keys gets no line.
- **An explicit Save, in both places** (`RunbookSwitchesForm`). The server's 409
  `DUPLICATE_REQUEST` for a repeated body does not reach these writes: it needs an
  `X-Session-Id`, which they do not carry.
- A preference never saved is `null` and follows the deployment (`defaults`). Save
  sends `null` for the box the user left alone; writing both would freeze it.

### Creator and driver (ADR-020)

A case has a **creator** (`user_id`) and one **driver** (`driver_id`, always the
EFFECTIVE driver on the wire — the creator until they hand it on). Four
questions, three predicates in `src/lib/cases/driver.ts`, each failing CLOSED on
an unknown id:

| Question | Predicate | What it gates |
|---|---|---|
| Is there a composer here? | `isCaseDriver` | the conversation surface (`isDriver` into `resolveCaseConversationLayout`), `CaseTabs readOnly`, `ConversationDock readOnly` |
| Is there a Share button? | `isCaseCreator`, and the case neither `deleting` nor archived | `canShare` (governance: share, unshare, delete; an archived case keeps the last two, in `ArchivedCase`) |
| Does the runbook banner link to the KB? | `isCaseCreator` | `CaseTabs viewerIsCreator` → `ReportTab` (the case's draft is the creator's, ADR-020 D6) |
| Is there a "Change driver" control? | `mayReassignDriver` + a candidate other than the current driver, and the case neither `deleting` nor archived | `CaseDriverField` (`handOffWithheld`) |

- A creator who handed the case on reads it like any teammate until they take
  it back.
- ‼ **Absent is not null** (`effectiveDriverId`). An ABSENT `driver_id` key is a
  core older than 13.2.0, where the creator was the only writer, so the creator
  drives. The Dashboard and the API deploy independently (separate image tags),
  so the Dashboard can run ahead of its core, and reading "absent" as "nobody
  drives" took every creator's composer away. A PRESENT `null` (which no 13.2.0
  core sends) matches nobody, and so does any other id: read-only. The rule is
  for `CaseSummary` / `CaseDetail` only: on the operator's `AdminCaseMetadata`
  row the field arrived later (13.4.0), so absent there is "not reported", never
  the creator (see AdminCaseListPage).
- **The hand-off** (`CaseDriverField`, in the meta row, keyed by case): offered
  to the creator or the effective driver when `GET /cases/{id}/driver-candidates`
  names someone OTHER THAN THE CURRENT DRIVER — so never in standalone or on an
  unshared case, where the creator is the only candidate and drives — and on
  terminal cases too (they still have driver-only writes). Not "more than one
  candidate": a driver who is no longer a candidate (a failed release, or an
  unshare that raced a reassignment, ADR-020 D3) leaves the creator as the only
  candidate, and handing the case back to them is the recovery. A reader who
  may not hand off never has their candidates read. It is a **disclosure of
  buttons, not a `<select>`**: a closed native select fires `change` on arrow
  keys in some browsers, and a change here takes the composer away. Escape
  closes and returns focus to the toggle; a `pointerdown` outside (mouse,
  touch, pen — not `mousedown`, which misses an iOS tap, and not `blur`, which
  fires with nowhere to go when Safari does not focus a clicked button) closes
  it; after a hand-off, or when the control unmounts under focus, focus lands
  on the driver's name. One PUT at a time:
  the candidates are disabled while one is in flight. A candidates read that a
  newer one superseded is dropped. The status line is always rendered and outside the control,
  because the control disappears when a non-creator hands the case away.
- **Success** applies the PUT's `driver_id` / `driver_display_name` to the page
  AT ONCE (so the dock and the read-only state follow in the same render), then
  re-reads the case quietly.
- **An answer that lands after the user moved to another case reaches
  nothing**, by two guards: the field drops it once unmounted (it is keyed by
  case), and the page's handlers compare the case id against the ROUTE's
  (`routeCaseIdRef`) before applying or re-reading — a callback's own closure
  would re-read the old case under the new URL. **409** `CASE_ARCHIVED`: says so and
  re-reads the case. **409** `CASE_VERSION_CONFLICT`: says someone else
  changed it, re-reads the case and the candidates. **422**: the candidate list
  was stale — re-reads it. **403 / 404**: no longer allowed — re-reads the case.
- **A quiet re-read that answers 404 or 403 leaves the case** (#208): the viewer
  can no longer read it, so `loadCase` sets the page-level error and drops the
  case, as the initial load does. This holds for every quiet caller (a turn, a
  hand-off, a refused hand-off, a share change), but for a rendered panel that
  is not replaced ("An archived case", below). Any other failure (network,
  5xx) keeps the page as it was: the action that triggered the re-read reports
  its own error. The error view replaces the whole page, unmounting whatever
  the user stood on (after a refused hand-off, the driver's name), so its
  message is `role="alert"` and takes focus on mount (`CaseErrorMessage`)
  rather than letting focus drop to `<body>` unannounced.
- **Redacted sources** (contract 13.1.0): a runbook the viewer cannot open is
  rendered by the pinned `@faultmaven/copilot-ui` as "A runbook you don't have
  access to". Sources appear only inside the panel (dock or narrow live tab);
  `TranscriptView` and the Markdown export render no source list.
  `src/test/copilot/redactedSources.test.tsx` holds the pinned renderer to it.

Bound by `src/test/pages/CaseDetailDriver.test.tsx`,
`src/test/lib/cases/driver.test.ts` and
`src/test/components/CaseTableParties.test.tsx`.

### An archived case (contract 19.14.0, FaultMaven/faultmaven#3576)

`CaseDetail.archive` set means read-only, in no list, and readable only through
`GET /cases/{id}/record`. An older core sends neither `archive` nor `archives_at`,
and then nothing below happens.

- **The record replaces the page's body** (`ArchivedCase`): no tabs, dock,
  composer, export or hand-off, `?tab=` ignored, and none of their requests. Its
  text is a text node, never Markdown or HTML; the first 200,000 characters are
  shown and "Download record" saves the whole text already read. 503: an error
  with "Try again". 404: the case is read again, which shows it live (the
  archiving was undone) or not found.
- **Its creator keeps two writes**: "Remove" per team, and "Delete case". While
  the case is also `deleting` the deleting notice shows, and neither is offered.
- **No count, and not the description**: the server sends zeros and a fixed text.
- ‼ **The panel of an archived case goes only by "Open the record"**, a reload, or
  a 404 to the read that the panel's own word started (below). It alone holds a refused
  question, unsent text or a turn on its way. When a read finds the case archived under a rendered one,
  hidden behind a collapsed dock included, the tabs go and the panel stays WHERE IT
  STANDS, whatever the width, the chat preference or the driver say by now
  (`resolveCasePage`, which holds the table; the panel reports its place,
  `onPanelAt`). One that is loading or failed holds nothing: the record shows. The
  panel is told `archived`, so it is read-only whatever its own reads say.
- **Which answers the page takes** is one condition in `loadCase` (THE RULE in
  `CaseDetailPage`); beside an archived case it does not ask who started the read. Of
  one it does not take the page says so (`KEPT_TEXT`: `live`, `gone`), but for a return
  to a live case, until an answer is taken; a later failure does not replace the
  sentence. After `gone` the re-reads of a running delete end.
- **Beside an archived case, a 404 to the read that `onCaseChanged` started is taken**, or
  to one that superseded it before it settled: the not-found page. The panel closes a
  case that its own read finds gone, and then tells of it. Every read that settles
  clears its word (`panelToldRef`), a failed one too. A 403 is not taken: the panel
  keeps its text. Beside a live case the word changes nothing.
- **"Open the record"**, the page's button or the panel's link (`onOpenRecord`), reads
  the case and shows the record if the answer has `archive`. Every answer and every
  failure ends the asking. Never `onCaseChanged`, which only reads again. What was
  opened is that `archived_at`'s: archived again later, the panel is kept again.
- **The read on return**: the case is read again when the page is focused or
  becomes visible, never beside another read of it and not under the Share
  dialog. One `GET /cases/{id}`; the tabs follow `updated_at`, so an unchanged
  case costs no more. A tab whose read answers 409 `CASE_ARCHIVED` has the page read
  the case too (`CaseArchivedContext`).
- **The coming date** (`archives_at`, from 14 days ahead) stands in the header
  card, in the package's words (`archivingNotice`).

Bound by `src/test/pages/CaseDetailArchived.test.tsx` and, with the real panel,
`CaseDetailArchivedPanel.test.tsx`.

### Layout

The root height is CONDITIONAL on `layout.viewportBounded` (an archived case's
record has no composer and grows): `h-dvh min-h-[40rem]
flex flex-col` when a composer is on the page, `min-h-screen` when none is.
Never `h-screen` on the bounded branch: `vh` ignores mobile browser toolbars, so
the bottom of the page ends up under them, and the `min-h-[40rem]` floor is what
makes a genuinely short window scroll rather than crush the panel. The panel
takes the room the page has left it, and the `min-h-0` chain from the page root
down to it is load-bearing: one missing instance re-creates the
composer-below-the-fold bug in silence. Bound by
`src/test/pages/CaseDetailLayout.test.tsx`.

### Where the conversation renders (ADR-018 D2) — the detail

ONE question, asked once by `CaseDetailPage` through
`src/lib/cases/conversationSurface.ts` and handed down whole: *does this user
have a composer somewhere else?*

| Preference | Width | Driver? | Conversation renders in |
|---|---|---|---|
| on | any | yes | the Transcript tab, **read-only** (`TranscriptView`) |
| off | wide | yes | **the dock** — Transcript tab hidden |
| off | wide, dock collapsed | yes | the Transcript tab, read-only (the rail is still a composer) |
| off | narrow | yes | the Transcript tab, **live panel** (no dock at this width) |
| — | any | **no** | the Transcript tab, read-only |

- `resolveCaseConversationLayout` returns `{surface, dockPresent,
  transcriptTabShown, viewportBounded}` **together**, because three consumers
  would otherwise re-derive them from the same inputs and any two disagreeing
  is a visible defect: two live panels on one page, a default tab that is not
  in the strip, or a dock with no column height.
- **A collapsed dock is not a fifth rule.** It is still a composer one click
  away, so the same question sends the tab back as the *record* — which is how
  "exactly one surface renders the conversation" stays true through a collapse
  without the panel ever moving between two mount points. Narrow width is
  genuinely different: no dock exists, so a read-only tab would leave a guest
  with no composer at all.
- **`prefersExtension` is the user's own preference** (ADR-018 D3), read from
  `src/lib/copilot/chatSurfacePreference.ts` — per browser profile, defaulting
  OFF, never set by detection. It governs the interactive surfaces only: the
  dock, the `New Case` nav item and `/investigate`, and the D0 advertisement.
  It NEVER governs the ability to read a conversation.
- **The page is viewport-bounded exactly when a composer is on it.** `h-dvh
  min-h-[40rem]` buys one thing — a composer above the fold — so a page with
  none goes back to `min-h-screen` and grows.
- **The dock mounts on first open and HIDES thereafter.** Never opened → no
  package chunk, no session, no transcript fetch. Opened then collapsed → the
  same instance, hidden, so an in-flight turn survives. The flag is one-way on
  purpose.
- **Known gap**: crossing the 1024px breakpoint moves the panel between the
  dock and the tab, which is a remount. The ADR requires the *collapse* case
  only; a resize mid-turn would lose it.
- **Toggling the dock is a LAYOUT gesture and never navigates the record.** The
  active tab is REMEMBERED (`chosen`, adjusted during render): the URL wins
  whenever `?tab=` names one, otherwise the last thing displayed. A default
  computed from the dock's state moves the user when Transcript enters or
  leaves the strip. A `?tab=` the strip cannot honour is CLEARED from the URL
  rather than ignored, because `?tab=` is the cross-frontend linking contract
  and a dropped value makes the address bar describe something that is not
  rendered.
- **The dock's toggle is ONE button whose label changes**, not one per state.
  Two buttons in exclusive branches unmounted the control the user was standing
  on, dropping keyboard focus to `<body>` and taking the `aria-expanded`
  announcement with it. Its `aria-controls` target is always rendered, empty
  until first open, so the reference never dangles.
- **The read-only transcript is hidden, not unmounted, across tab switches** —
  the same rule as the live arm and for the same reason: `getCaseMessages`
  pages at 100 messages a request, so unmounting cost a long case several round
  trips and a loading flash on every visit.
- Bound by `src/test/lib/cases/conversationSurface.test.ts` (D2's table),
  `src/test/pages/CaseDetailConversation.test.tsx` (readable in every state;
  record and conversation at once; one panel per page; collapse keeps the
  instance) and `src/test/copilot/noPanelOnReadOnlyTranscript.test.tsx` (the
  read-only arm imports the package zero times — its own file, because a module
  import is cached per test file).

## AdminCaseListPage (`/admin/cases`) — cloud operator only

Cross-tenant "All Cases" list (ADR-012 D9) — every user's cases on the server
(Copilot- and Slack-agent-originated). Backed by `GET /api/v1/admin/cases`;
state/source filters only.

- **Gated by `canViewAllCases(deployment, isAdmin)` → the cloud `platform_admin`
  only**, for BOTH the routes (`/admin/cases`, `/admin/cases/:caseId`) and the
  nav item — one predicate, so they cannot drift.
- ‼ **Standalone is single-user by design** (a personal assistant run locally,
  which is what makes its passwordless username login acceptable), so there is
  nothing there for this view to show: "every case on the server" and "my
  cases" are the same list — measured on a live stack, `GET /cases` and
  `GET /admin/cases` returned the same ids — while its content arm wrote an
  operator-access audit row for reading your own case. Standalone can
  technically hold more accounts (`faultmaven.sh create-user`; only the
  bootstrap one is the operator), but **multi-user standalone is not a
  supported configuration** and earns no route, nav slot or branch. Several
  people means `AUTH_MODE=oauth`, which this app reads as cloud and which
  brings real identity, teams and RBAC (#177, #178).
- ‼ An unconfirmed deployment ALLOWS, and **neither surface waits for
  detection** — the route carries no clause the nav lacks. ⛔ Do not add a
  wait: `configStatus` flips to `'unreachable'` after the FIRST failed
  `/auth/config` attempt and only THEN runs the retry ladder (1s + 3s, then a
  30s reprobe), so no `configStatus` value means "settled", and a gate keyed on
  it guesses through the ladder anyway while blanking the route for up to the
  8s fetch timeout. Failing closed would bounce a cloud operator off their own
  bookmark for a client check whose authority is the backend. The residual cost
  is a standalone operator briefly seeing both while `/auth/config` is down,
  which the reprobe heals. Bound on App's real route table by
  `src/test/pages/adminCasesRoute.test.tsx` — a hand-built router tests the
  guard component and not the wiring, which is how `ChatSurfaceRoute`'s
  deletion once left 1200 tests green.
- The response is a union **discriminated on `view`**, and the page narrows on
  it rather than on the deployment mode, so rendered columns cannot drift from
  served policy: `view: "full"` (standalone) renders `CaseTable` with titles;
  `view: "metadata"` (cloud) renders `AdminCaseMetadataTable` — ids / state /
  timestamps / counts, **no title or description** (user free text is content
  and needs the audited break-glass path, faultmaven#815). Every id on it — case,
  Owner (`user_id`), Driver (`driver_id`), Enterprise — is whole and
  `select-all`, so one click selects it: operators copy an account's id from
  the row to look it up (#208). The **Driver** is the effective driver
  (contract 13.4.0), an id and never a name (ADR-012 D9 classes display names
  as content). `null` renders the muted "—" spoken "Unknown" (neither account
  exists any more); an ABSENT key renders "not reported" — a core older than
  13.4.0. ⛔ Do not resolve it through `effectiveDriverId` / `driverLabel`:
  their absent-means-creator rule (absent on `CaseSummary` = pre-13.2.0, when
  only the creator wrote) mislabels every handed-on case on a 13.2/13.3 core,
  which drives but omits the field from this row. Whole ids make the row wide,
  so `AdminCaseMetadataTable` scrolls sideways per the table-card rule above —
  clipped, the right-hand "Open content" link was unreachable below ~1000px.
  `AdminCaseMetadataTable`, not `CaseTable`, is the operator's real surface —
  cloud is the only deployment that reaches the page and it serves `metadata`;
  `full` renders only in the degraded window before deployment detection
  lands — so an operator affordance belongs here. Under
  `TENANT_PROVIDER=multi` the metadata view spans every enterprise (contract
  9.1.0), so it carries an **Enterprise** column (the whole id, never a
  prefix). If the server cannot read across enterprises it fails closed with a
  5xx — never a list narrowed to one enterprise — and the page shows that
  error *instead of* a table.
- Where a row opens depends on **ownership**, on both arms: the operator's OWN
  cases open at `/cases/{id}` (the full case page — routing them through the
  operator view would strip it and write an access-audit row for their own
  data); everyone else's open at `/admin/cases/{id}` (the audited operator
  read), because `/cases/{id}` has no operator bypass and 404s on cases the
  operator does not own (faultmaven#846). The ENTERPRISE travels on the
  operator link (`?enterprise=`) because requesting a grant needs it —
  `BreakGlassGrantRequest.enterprise_id`, the isolation tenant (ADR-017 D1),
  never the billing organization.

## AdminCaseContentPage (`/admin/cases/:caseId`)

Operator break-glass content view (ADR-012 D9, faultmaven#815), same
`canViewAllCases` guard as the list. Reads `GET /api/v1/admin/cases/{id}` +
`/messages`; renders the case title/description/state and the transcript via the
shared `TranscriptView`. The **response's `access` discriminator** decides the
banner — `standing` (standalone: recorded, not gated) vs `break_glass` (cloud:
names the grant, its reason and remaining TTL, with "End access now") — never
the app's notion of the deployment. Without a live grant the backend refuses and
the page shows the refusal plus a `BreakGlassRequestDialog`; content only ever
arrives inside a successful response, so there is no state in which the page
holds content it should be hiding.
