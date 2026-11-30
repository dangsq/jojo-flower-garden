// Runs only against an in-memory PostgreSQL (PGlite) instance, never CloudBase.
// npm install --prefix /tmp/garden-sql-qa @electric-sql/pglite
// PGLITE_MODULE=/tmp/garden-sql-qa/node_modules/@electric-sql/pglite/dist/index.js node cloudbase/tests/community.local.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const modulePath = process.env.PGLITE_MODULE;
if (!modulePath) throw new Error('Set PGLITE_MODULE to an installed PGlite module.');
const { PGlite } = await import(pathToFileURL(modulePath).href);
const db = new PGlite();
await db.exec(`
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id bigserial PRIMARY KEY, sub text UNIQUE NOT NULL);
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
    $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'sub' $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'role' $$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;
  CREATE SCHEMA storage;
  CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean,
    file_size_limit bigint, allowed_mime_types text[]);
  CREATE TABLE storage.objects (id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    name text NOT NULL, bucket_id text NOT NULL, owner_id text,
    created_at timestamptz DEFAULT now(), metadata jsonb,
    UNIQUE(bucket_id, name));
  GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
  GRANT ALL ON ALL TABLES IN SCHEMA storage TO anon, authenticated, service_role;
`);
const migrationDir = new URL('../migrations/', import.meta.url);
const migrations = (await readdir(migrationDir)).filter(name => /^\d{14}_.+\.sql$/.test(name)).sort();
for (const name of migrations) await db.exec(await readFile(new URL(name, migrationDir), 'utf8'));

const model = { version: 3, hasClay: true, baseField: null, history: [{ type: 'shape', kind: 'calla' }], cursor: 1 };
let checks = 0;
function check(condition, message) { assert.ok(condition, message); checks++; }
async function as(uid, fn, role = 'anon', claimExtras = {}) {
  await db.exec(`SET ROLE ${role}`);
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role, ...(uid === 'anon' ? { meta: { platform: 'PublishableKey' } } : {}), ...claimExtras })]);
  try { return await fn(); }
  finally { await db.exec('RESET ROLE'); await db.query("SELECT set_config('request.jwt.claims', '{}', false)"); }
}
async function rpc(name, args = []) {
  const result = await db.query(`SELECT public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) AS result`, args);
  return result.rows[0].result;
}
async function reject(fn, pattern) { await assert.rejects(fn, pattern); checks++; }
async function upload(uid, request = randomUUID()) {
  const path = `${uid}/${request}.png`;
  await as(uid, () => db.query("INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('garden-previews',$1,$2)", [path, uid]));
  return { request, path };
}
async function publish(uid, name = '一朵花') {
  const { request, path } = await upload(uid);
  const result = await as(uid, () => rpc('garden_publish_work', [name, path, model, request]));
  return { ...result, request, path };
}

check((await as('anon', () => rpc('garden_list_works', [1, 24, 'public', 'new']))).total === 0, 'empty public list');
await reject(() => as('anon', () => rpc('garden_publish_work', ['fake', 'anon/x.png', model, randomUUID()])), /GARDEN_AUTH_REQUIRED/);
check((await db.query('SELECT count(*)::int AS n FROM auth.users')).rows[0].n === 0, 'guest sessions do not require auth.users records');
// Use the callable anon SQL role while injecting a forbidden JWT role to prove
// the function body rejects it independently of PostgreSQL EXECUTE grants.
await reject(() => as('guest-a', () => rpc('garden_vote', [randomUUID()]), 'anon', { role: 'service_role' }), /GARDEN_AUTH_REQUIRED/);
await reject(() => as('guest-a', () => rpc('garden_vote', [randomUUID()]), 'anon', { meta: { platform: 'PublishableKey' } }), /GARDEN_AUTH_REQUIRED/);
await reject(() => as('', () => rpc('garden_vote', [randomUUID()])), /GARDEN_AUTH_REQUIRED/);
await reject(() => as('guest-a', () => db.query("INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('garden-previews',$1,'guest-a')", [`guest-b/${randomUUID()}.png`])), /row-level security/);
const a = await publish('guest-a');
check(a.work.name === '一朵花' && a.work.status === 'published' && a.work.votes === 0 && a.work.isOwner, 'publish derives identity and counter');
const retry = await as('guest-a', () => rpc('garden_publish_work', ['ignored', a.path, model, a.request]));
check(retry.duplicate && retry.work.id === a.work.id, 'publish idempotency');
check((await as('guest-b', () => rpc('garden_get_work', [a.work.id]))).model === null, 'other viewer cannot fetch model');
check((await as('guest-a', () => rpc('garden_get_work', [a.work.id]))).model.version === 3, 'owner receives model');
await reject(() => as('guest-b', () => rpc('garden_remove_work', [a.work.id])), /GARDEN_NOT_FOUND/);
await reject(() => as('guest-b', () => db.query('SELECT * FROM public.garden_works')), /permission denied/);
await reject(() => as('guest-a', () => db.query('UPDATE public.garden_works SET votes=999')), /permission denied/);
await reject(() => as('guest-a', () => db.query("INSERT INTO public.garden_admins(uid) VALUES ('guest-a')")), /permission denied/);

const firstVote = await as('guest-b', () => rpc('garden_vote', [a.work.id]));
check(firstVote.votes === 1 && !firstVote.duplicate && firstVote.voted, 'first vote increments');
const repeatVote = await as('guest-b', () => rpc('garden_vote', [a.work.id]));
check(repeatVote.votes === 1 && repeatVote.duplicate, 'repeat vote does not increment');
check((await as('guest-c', () => rpc('garden_vote', [a.work.id]))).votes === 2, 'second identity increments once');
check((await as('guest-b', () => rpc('garden_list_works', [1, 24, 'public', 'popular']))).items[0].voted, 'list contains caller vote state');
await as('guest-b', () => rpc('garden_report_work', [a.work.id, 'inappropriate']));
await as('guest-b', () => rpc('garden_report_work', [a.work.id, 'spam']));
check((await db.query('SELECT count(*)::int AS n FROM public.garden_reports')).rows[0].n === 1, 'duplicate report ignored');
check((await as('anon', () => rpc('garden_list_works', [1, 24, 'public', 'new']))).total === 1, 'report does not automatically hide');
await reject(() => as('guest-b', () => rpc('garden_admin_list', [1])), /GARDEN_FORBIDDEN/);
await reject(() => as('guest-b', () => rpc('garden_admin_moderate', [a.work.id, 'hidden'])), /GARDEN_FORBIDDEN/);
await db.query("INSERT INTO public.garden_admins(uid) VALUES ('guest-admin')");
const admin = await as('guest-admin', () => rpc('garden_admin_list', [1]));
check(admin.items[0].reportCount === 1 && admin.items[0].reports[0].reason === 'inappropriate', 'admin reports include reasons without reporter UID');
await as('guest-admin', () => rpc('garden_admin_moderate', [a.work.id, 'hidden']));
check((await as('anon', () => rpc('garden_list_works', [1, 24, 'public', 'new']))).total === 0, 'hidden omitted publicly');
await reject(() => as('guest-b', () => rpc('garden_get_work', [a.work.id])), /GARDEN_NOT_FOUND/);
check((await as('guest-a', () => rpc('garden_get_work', [a.work.id]))).model.version === 3, 'hidden owner can continue editing');
check((await as('guest-b', () => db.query('SELECT name FROM storage.objects'))).rows.length === 0, 'hidden private preview not publicly accessible');
check((await as('guest-a', () => db.query('SELECT name FROM storage.objects'))).rows.length === 1, 'owner can read hidden preview');
const update = await as('guest-a', () => db.query('UPDATE storage.objects SET metadata=$1 WHERE name=$2 RETURNING id', [{ overwrite: true }, a.path]));
check(update.rows.length === 0, 'published/hidden preview cannot be overwritten');
await as('guest-a', () => rpc('garden_remove_work', [a.work.id]));
const mine = await as('guest-a', () => rpc('garden_list_works', [1, 24, 'mine', 'new']));
check(mine.total === 1 && mine.items[0].status === 'deleted', 'withdrawn work retained in personal library');
check((await as('guest-a', () => rpc('garden_get_work', [a.work.id]))).model.version === 3, 'withdrawn model retained for editing');
await reject(() => as('guest-admin', () => rpc('garden_admin_moderate', [a.work.id, 'published'])), /GARDEN_NOT_FOUND/);

const bad = await upload('guest-c');
await reject(() => as('guest-c', () => rpc('garden_publish_work', ['bad', bad.path, { ...model, history: [{ type: 'add', radius: 0.2, ink: '#ff00ff', points: [[999, 0, 0]] }] }, bad.request])), /GARDEN_INVALID_INPUT/);
await reject(() => as('guest-c', () => rpc('garden_publish_work', ['bad', bad.path, { ...model, payload: 'x'.repeat(2097152) }, bad.request])), /GARDEN_INVALID_INPUT/);
for (let i = 0; i < 5; i++) await publish('guest-limited', `限额${i}`);
await reject(() => publish('guest-limited', '第六朵'), /GARDEN_RATE_LIMIT/);
const extraPreviews = Array.from({ length: 20 }, () => [`guest-c/${randomUUID()}.png`]);
for (const [path] of extraPreviews) await db.query("INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('garden-previews',$1,'guest-c')", [path]);
await reject(() => upload('guest-c'), /GARDEN_RATE_LIMIT/);
check((await db.query("SELECT count(*)::int AS n FROM public.garden_votes WHERE work_id=$1", [a.work.id])).rows[0].n === 2, 'vote count records remain consistent');

console.log(JSON.stringify({ ok: true, checks, migrations, scope: 'local PostgreSQL syntax, identity, RPCs, grants, RLS, limits; gateway/storage uploads and true multi-session races require deployed tests' }));
await db.close();
