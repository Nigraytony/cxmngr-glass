# `src/data` — data-access + offline core

This directory holds the **repository layer** (the seam between Pinia stores and
the network) and the **offline core** (IndexedDB + outbox + checkout engine).
Design rationale lives in [`docs/offline_phase1_design.md`](../../docs/offline_phase1_design.md).

## Repositories (live, online today)

Each Phase-1 entity has a repository that the matching Pinia store calls instead
of hitting `http.*` directly:

- `activitiesRepository.ts`, `issuesRepository.ts`, `equipmentRepository.ts`, `actionsRepository.ts`
- `spacesRepository.ts`, `systemsRepository.ts`, `tasksRepository.ts` (offline side shared in `localRecords.ts`)
- `templatesRepository.ts` — readable offline, to make equipment from; changed online only
- `optimistic.ts` — shared `__v` optimistic-concurrency helpers (`withVersion`, `staleVersionConflict`).

Repositories return raw server payloads; stores keep normalization, in-memory
state, and logging. This is the single place a local/offline path will plug in.

## Offline core

- `db.ts` — Dexie schema: entity tables (`activities`, `issues`, `equipment`,
  `actions`, `spaces`, `systems`, `tasks`, `templates`, `projects`), `photos` (blobs), the `outbox`, and `meta` (checkout row).
- `clientId.ts` — client-generated, ObjectId-compatible `_id`s so offline creates
  have a valid id before the server sees them (design decision D2).
- `outbox.ts` — ordered queue of pending offline mutations (`enqueue`/`all`/`forProject`/`count`/`remove`/`clear`).
- `checkout.ts` — `checkoutProject()` hydrates a project's entities into IndexedDB;
  `checkInProject()` replays the outbox back through the repositories (see
  "Check-in" below); `discardCheckout()`.
- `merge.ts` — the field-by-field, three-way merge check-in uses.
- `offlineSession.ts` — reopens the app without a network on a checked-out project.
- `../stores/offline.ts` — Pinia store: online/offline status, checkout state,
  pending count, and thin wrappers over the engine. **Inert until `init()` is called.**

### Check-in

Teammates can keep editing online while a project is checked out. Each queued
edit keeps `base`, the record as it was before the edit, so check-in can tell who
changed what:

- changed on one side only: kept, down to single checklist questions, attributes
  and components;
- both changed the same thing: **nothing is overwritten**. The op stays queued
  with `review`, and `CheckInReview.vue` asks which to keep. An answer holds only
  for the server value that was shown;
- edited here, deleted online: leave it deleted, or create it again;
- deleted here, changed online: keep it, or delete it anyway;
- refused by the server, or a photo that failed: listed with the reason, to retry
  or discard.

The checkout ends only when nothing is queued. Ops from before `base` existed are
compared with the server field by field, and every difference is asked about.

Lists are matched by `key`, `id` or `_id`, or by position when neither side
removed, reordered or reworded items. Otherwise the whole list is one question.
Comments are matched by author and time instead, because one written offline has
no id yet. Removed activity comments stay in the queued list as
`{ _id, removed: true }`, which is what the server needs to delete them.

New records are sent before edits, in the order spaces, systems, equipment,
activities, actions, issues, tasks. The comments and linked issues of a new record follow as an edit, since
creating it ignores them and the issues may not exist yet.

Actions, spaces, systems and tasks are always compared with the server by
content: not everything that changes them there also raises their version.
Deleting a space or system offline clears the links to it locally, as the server
does when the delete arrives (`clearLinks`).

`meta.saved` counts what a checkout saved. A checkout without it was made by an
older app version and is completed when the app is next online (`completeCheckout`).

Pages without offline data are listed in `src/utils/offlinePages.ts`; the layout
says so instead of showing them empty.

### Opening the app offline

Checkout stores the user and project next to the grant. If the server can't be
reached at start-up, the app opens on that project until the grant expires. It
needs a real sign-in after signing out, or when the server answers and refuses.

### Routing gate

`offlineGate.ts` is a leaf module (no internal imports) holding the routing
state, so repositories can read it without the cycle
`repository -> offline store -> checkout -> repository`. The offline store pushes
state in (`setCheckedOutProject`, `setOnline`); repositories call
`useLocal(projectId?)`, which is true only when a project is checked out AND
we're offline AND the op targets that project. Defaults make it always false, so
the live app is unchanged until offline mode is activated.

### Status: wired repositories

All repositories above route through the gate:
- **reads** (`list`/`get`) → IndexedDB when `useLocal()`,
- **writes** (`create`/`update`/`remove`) → IndexedDB + a coalesced `outbox` op
  (`outbox.recordWrite`), using `clientId` for creates,
- **offline-only gaps**: activity reports and equipment server-side duplicate throw
  `OfflineUnsupportedError` (equipment's store then falls back to a local-create copy).
- **photos** queue in `db.photos` (`offlinePhotos.ts`) and upload after the outbox.

Notes per entity: offline-created **issues** have no server `number` until
check-in.

### Trying it (feature-flagged, OFF by default)

`offlineFeature.ts` gates the whole UI. Enable in devtools and reload:

```js
localStorage.setItem('offline.enabled', '1'); location.reload()
```

Admins can also switch it on per device in project Settings. The sidebar then
shows check out, check in and review. With the flag off, nothing initializes.

Backend support for **client-supplied `_id`s (D2) is done** — the four create
routes accept a validated client `_id` with idempotent replay (see
`backend-api/utils/clientId.js`).

**D1 is done, both halves.** Backend: `POST /api/projects/:id/checkout` (advisory
lock + offline grant), `POST /api/projects/:id/checkin` (release + revoke),
`POST /api/users/offline-grant/redeem` (grant → fresh access token), gated by the
`DISABLE_OFFLINE_SYNC` kill switch. Frontend:
- `deviceId.ts` — stable per-browser id (localStorage), bound to the grant.
- `checkoutClient.ts` — `acquireCheckout` / `releaseCheckout` / `redeemGrant`.
- the offline store's `checkout()` acquires the lock+grant then hydrates; the
  grant is persisted in the IndexedDB `meta` row.
- `checkIn()` redeems the grant first if the access token lapsed
  (`ensureOnlineSession`), drains the outbox, then on a clean drain releases the
  lock and clears local state.
- `discard()` releases the lock (best-effort) before wiping local state.
- `http.ts` suppresses the hard `/login` redirect while
  `isOfflineSessionActive()` (preserving queued edits), surfacing the re-auth
  modal instead.

Remaining hardening (not blockers for the beta): the grant is stored in plaintext
IndexedDB (design doc calls for encryption); offline issues show no `number`
until check-in.

## Tests

`tests/unit/{clientId,outbox,checkout}.test.ts` — the Dexie-backed tests use
`fake-indexeddb` (dev dependency) via `import 'fake-indexeddb/auto'`.
