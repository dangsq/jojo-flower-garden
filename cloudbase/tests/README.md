# Garden database verification

`community.local.mjs` executes the complete migration in an isolated, in-memory
PostgreSQL runtime. It never connects to CloudBase. It applies every SQL migration
in filename order. Its auth/storage fixtures use the column types observed in
this environment. No guest is inserted into `auth.users`: CloudBase guest
identities exist in signed sessions without persisted account records.

Run locally with a separate temporary dependency directory:

```sh
npm install --prefix /tmp/garden-sql-qa @electric-sql/pglite@0.3.14
PGLITE_MODULE=/tmp/garden-sql-qa/node_modules/@electric-sql/pglite/dist/index.js \
  node cloudbase/tests/community.local.mjs
```

The checks cover migration syntax, publishable-key and invalid-role rejection,
guest publication, request idempotency, owner-only model access, direct table
access denial, one vote per user/work, real counters, duplicate reports, explicit
admin assignment, moderation, withdrawn works retained in the owner's library,
private preview access, immutable published previews, model validation, and
publication/upload limits.

## Deployment

The initial migration is
`cloudbase/migrations/20261130114529_garden_community.sql`. It creates new garden
tables and RPCs without modifying existing application tables. It also creates
the private `garden-previews` bucket and bucket-scoped policies on
`storage.objects`. The follow-up `20261130120915_garden_guest_identity.sql` removes
the incorrect persisted-account requirement for signed guest sessions. Do not
re-run applied SQL directly or edit an already-applied migration.

```sh
tcb db pg migration up -e jojos-garden-soil-v1-d1af581b3f4 --dry-run --json
tcb db pg migration up -e jojos-garden-soil-v1-d1af581b3f4 --json
tcb db pg migration list -e jojos-garden-soil-v1-d1af581b3f4 --remote-only --json
```

Only a trusted management session may add a moderator, using that person's real
CloudBase `session.user.id` as `uid`:

```sql
INSERT INTO public.garden_admins(uid) VALUES ('<verified-user-uid>');
```

There is no browser RPC for assigning this role. Do not insert a random UID or
reuse a disposable QA guest as the permanent administrator.

## RPC contract

All entry points are called through `app.rdb().rpc(name, params)` and return a
JSON object. Check the SDK's `error` before using `data`.

| RPC | Parameters | Return |
| --- | --- | --- |
| `garden_list_works` | `p_page`, `p_size` (1–48), `p_scope` (`public`/`mine`), `p_sort` (`new`/`popular`) | `{items,page,pages,total}` |
| `garden_get_work` | `p_id` (UUID) | `{work,model}`; model is null for other viewers |
| `garden_publish_work` | `p_name`, `p_preview_path`, `p_model`, `p_request_id` (UUID) | `{work,duplicate}` |
| `garden_vote` | `p_id` | `{votes,voted,duplicate}` |
| `garden_remove_work` | `p_id` | `{ok}` |
| `garden_report_work` | `p_id`, `p_reason` | `{ok}` |
| `garden_admin_list` | `p_page` | `{items,page,pages,total}`; each item adds `reportCount` and up to 10 `reports` |
| `garden_admin_moderate` | `p_id`, `p_status` (`published`/`hidden`) | `{ok}` |

Work summaries contain `id`, `name`, `previewPath`, `createdAt`, `votes`, `voted`,
`status` and `isOwner`. They never include owner IDs or the full model. The
`mine` scope includes withdrawn (`deleted`) works and their models remain
accessible to the owner. Admin moderation cannot restore deleted works.

`newest` and `latest` are accepted aliases for `new`; `votes` aliases `popular`.
Page numbers clamp to the available pages; an empty collection has one empty
page. Report reasons are 1–240 characters, so the UI's
`inappropriate`/`abuse`/`spam`/`other` codes are accepted.

## Required live checks

The local test does not reproduce CloudBase's gateway, signed storage upload,
credentials, SDK behaviour, or independent concurrent database sessions. Before
release, check these through the deployed SDK using two isolated browser
contexts A and B:

1. Enable the intended guest provider and obtain an actual anonymous session.
   Verify that the signed session's `sub` matches `session.user.id`; guests do
   not need an `auth.users` row. A Publishable
   Key alone cannot publish, vote, report, read `mine` or use admin RPCs.
2. A uploads PNG to `garden-previews/<A uid>/<request UUID>.png`, then publishes.
   Storage existence and ownership must pass. A sees the model; B receives a
   summary and null model. The thumbnail displays using a signed URL.
3. Send simultaneous publication calls with the same request ID. They must
   return the same work ID and create only one row. Retrying an already-used
   request ID must never resurrect a hidden/deleted work.
4. Send simultaneous vote calls for the same A/work pair, then vote once as B.
   Exactly two records and two votes must result. Verify administratively:

   ```sql
   SELECT w.id, w.votes, count(v.work_id) AS recorded_votes
   FROM public.garden_works w
   LEFT JOIN public.garden_votes v ON v.work_id = w.id
   GROUP BY w.id HAVING w.votes <> count(v.work_id);
   ```

   The query must return no rows. Counting is done transactionally by the RPC;
   the client has no table UPDATE privilege.
5. B reports A's work twice. It remains public and has one report. B cannot
   moderate or become an admin. A real assigned admin can hide it. A can still
   fetch it and edit; B cannot fetch it or mint a new signed preview URL.
6. A withdraws the work. It remains in A's library with `status=deleted` and
   editable model, disappears publicly and cannot be restored by moderation.
7. Try invalid/oversized models, foreign preview paths, oversized/non-PNG
   uploads, direct table writes, a sixth publication in one hour, an eleventh
   report in one hour, and a 201st distinct vote in 24 hours. No rejected
   operation may leave a partial work, report or vote count behind.
8. Race upload/update of the preview against publication. Once the work exists,
   neither update nor deletion of the referenced preview is permitted. Upload
   retries should check whether the path exists and skip overwriting it.

## Limits and operating notes

- New publications are limited to 5 per rolling hour and 20 per rolling day.
  Withdrawn/hidden works still count. Duplicate requests do not consume quota.
- Reports are limited to 10 distinct works per rolling hour, votes to 200 per
  rolling day. A report never automatically changes visibility.
- The private bucket accepts PNG only, at most 1 MiB. Object names are exactly
  `<uid>/<UUID>.png`. Uploads are capped at 100 stored previews per UID and 20
  stored previews created in the last 24 hours. Removing unpublished objects
  frees these storage-count limits; these are not a total network-byte quota.
- Models are at most 2 MiB, version 3, with valid history, cursor and points.
  At most 1,000 history commands and 20,000 total stroke points/steps are
  accepted. A supplied base field must encode exactly 57³ × 4 bytes. Structural
  validation does not classify the depicted artwork.
- Guest identity is signed by CloudBase, but clearing browser data or creating
  a different guest produces a new UID. This prevents repeat votes by the same
  identity, not all votes by the same physical person. No admin is auto-created.
- Private signed preview links may remain usable until they expire after
  moderation. Use a short signing TTL; hiding does not revoke already-issued
  URLs. No browser-facing `service_role` or management secret is required.
- Business tables have RLS enabled with no ordinary-client table grants or
  policies. SECURITY DEFINER RPCs enforce identity internally because the
  CloudBase RPC gateway may not enforce `GRANT EXECUTE` itself.
- SDK errors expose one of `GARDEN_AUTH_REQUIRED`, `GARDEN_RATE_LIMIT`,
  `GARDEN_NOT_FOUND`, `GARDEN_FORBIDDEN`, or `GARDEN_INVALID_INPUT`. Map them to
  friendly Chinese messages; do not report success after a rejected request.
