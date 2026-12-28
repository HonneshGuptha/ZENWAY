// Isolated PostgreSQL/WASM contract test. Never connects to Supabase or uses real accounts.
// Usage: install @electric-sql/pglite in an external test directory, then set
// RENTAL_PG_MODULE to its absolute dist/index.js path and run this script from repository root.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
const { PGlite } = await import(process.env.RENTAL_PG_MODULE || "@electric-sql/pglite")
const db = new PGlite()
const renter = "11111111-1111-4111-8111-111111111111"
const owner = "22222222-2222-4222-8222-222222222222"
const other = "33333333-3333-4333-8333-333333333333"
const booking = "44444444-4444-4444-8444-444444444444"
const token = "55555555-5555-4555-8555-555555555555"
const wrongToken = "66666666-6666-4666-8666-666666666666"
let count = 0

async function check(label, fn) {
  await fn()
  count++
  console.log("PASS", label)
}
async function actingAs(id) {
  await db.exec("RESET ROLE; SET ROLE authenticated")
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id])
}
async function admin() {
  await db.exec("RESET ROLE")
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)")
}
const publish = async (start, shareToken = token, captured = "clock_timestamp()", lat = 13, lng = 77) =>
  (await db.query(`SELECT public.publish_rental_location($1,$2,$3,$4,$5,10,${captured}) AS accepted`,
    [booking, shareToken, start, lat, lng])).rows[0].accepted
const get = async () => (await db.query("SELECT * FROM public.get_rental_location($1)", [booking])).rows
const stop = async (shareToken = token) =>
  (await db.query("SELECT public.stop_rental_location($1,$2) AS stopped", [booking, shareToken])).rows[0].stopped

try {
  // Minimal scaffold reproduces only the dependencies of these two migrations.
  // Realtime.send is a recording stub, not the Supabase service.
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE SCHEMA auth; CREATE SCHEMA realtime;
    GRANT USAGE ON SCHEMA public, auth, realtime TO anon, authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, active boolean NOT NULL);
    CREATE FUNCTION public.is_active_verified_user(p uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS
      $$ SELECT EXISTS(SELECT 1 FROM profiles WHERE id=p AND active) $$;
    CREATE FUNCTION public.is_verified_student() RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT public.is_active_verified_user(auth.uid()) $$;
    CREATE TABLE public.rental_requests (
      id uuid PRIMARY KEY, owner_id uuid NOT NULL, renter_id uuid NOT NULL, status text NOT NULL,
      start_time timestamptz NOT NULL, end_time timestamptz NOT NULL,
      renter_confirmed_at timestamptz, owner_confirmed_at timestamptz
    );
    GRANT SELECT ON public.rental_requests TO authenticated;
    ALTER TABLE public.rental_requests ENABLE ROW LEVEL SECURITY;
    CREATE POLICY participant_read ON public.rental_requests FOR SELECT TO authenticated
      USING (owner_id=auth.uid() OR renter_id=auth.uid());
    CREATE TABLE realtime.messages (payload jsonb,event text,topic text,private boolean,extension text DEFAULT 'broadcast');
    ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON realtime.messages TO authenticated;
    CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS
      $$ SELECT current_setting('realtime.topic',true) $$;
    CREATE FUNCTION realtime.send(p jsonb,e text,t text,v boolean) RETURNS void LANGUAGE sql AS
      $$ INSERT INTO realtime.messages(payload,event,topic,private) VALUES(p,e,t,v) $$;
  `)
  for (const file of ["20261221051459_rent_live_location_v1.sql","20261221061000_rent_live_location_cleanup.sql"]) {
    await db.exec(readFileSync("supabase/migrations/" + file, "utf8"))
  }
  await db.query("INSERT INTO public.profiles VALUES ($1,true),($2,true),($3,true)", [renter, owner, other])
  await db.query("INSERT INTO public.rental_requests VALUES($1,$2,$3,'accepted',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour',null,null)", [booking,owner,renter])

  await check("anonymous RPC and direct table access denied", async () => {
    await db.exec("SET ROLE anon")
    await assert.rejects(() => get(), /permission denied/i)
    await assert.rejects(() => db.query("SELECT * FROM public.rental_live_locations"), /permission denied/i)
    await actingAs(renter)
    await assert.rejects(() => db.query("SELECT * FROM public.rental_live_locations"), /permission denied/i)
    await assert.rejects(() => db.query("SELECT public.purge_expired_rental_locations()"), /permission denied/i)
  })
  await check("owner and unrelated student cannot publish", async () => {
    await actingAs(owner); assert.equal(await publish(true), false)
    await actingAs(other); assert.equal(await publish(true), false)
  })
  await check("renter explicit start; cannot read owner RPC", async () => {
    await actingAs(renter); assert.equal(await publish(true), true); assert.equal((await get()).length, 0)
  })
  await check("owner alone sees one current fix", async () => {
    await actingAs(owner); const rows = await get()
    assert.equal(rows.length, 1); assert.equal(rows[0].latitude,13); assert.equal(rows[0].longitude,77)
    await actingAs(other); assert.equal((await get()).length,0); assert.equal(await stop(),false)
  })
  await check("private invalidation contains no coordinates and owner policy denies other accounts", async () => {
    await admin(); const rows = (await db.query("SELECT * FROM realtime.messages")).rows
    assert.ok(rows.length > 0)
    assert.ok(rows.every(r => r.private && r.event === "changed" && Object.keys(r.payload).length === 0))
    await db.query("SELECT set_config('realtime.topic',$1,false)", ["rent-location:"+booking])
    await actingAs(owner); assert.ok((await db.query("SELECT * FROM realtime.messages")).rows.length > 0)
    await actingAs(renter); assert.equal((await db.query("SELECT * FROM realtime.messages")).rows.length, 0)
    await actingAs(other); assert.equal((await db.query("SELECT * FROM realtime.messages")).rows.length,0)
  })
  await check("wrong token, old timestamp and out-of-range coordinate rejected; valid update overwrites", async () => {
    await actingAs(renter)
    assert.equal(await publish(false,wrongToken),false)
    assert.equal(await publish(false,token,"clock_timestamp()-interval '31 seconds'"),false)
    assert.equal(await publish(false,token,"clock_timestamp()",91),false)
    assert.equal(await publish(false,token,"clock_timestamp()",13.5,77.5),true)
    await actingAs(owner); const rows=await get()
    assert.equal(rows.length,1); assert.equal(rows[0].latitude,13.5)
  })
  await check("another token cannot stop; exact token revokes and cannot resurrect via update", async () => {
    await actingAs(renter); assert.equal(await stop(wrongToken),true)
    await actingAs(owner); assert.equal((await get()).length,1)
    await actingAs(renter); assert.equal(await stop(),true); assert.equal(await publish(false),false)
    await actingAs(owner); assert.equal((await get()).length,0)
  })
  await check("inactivity expiry purges row and blocks stale-token update", async () => {
    await actingAs(renter); assert.equal(await publish(true),true)
    await admin(); await db.query("UPDATE public.rental_live_locations SET updated_at=clock_timestamp()-interval '91 seconds' WHERE booking_id=$1",[booking])
    await actingAs(owner); assert.equal((await get()).length,0)
    await actingAs(renter); assert.equal(await publish(false),false)
    await admin(); assert.equal((await db.query("SELECT count(*)::int AS n FROM public.rental_live_locations")).rows[0].n,0)
  })
  await check("completion confirmation triggers deletion and blocks new start", async () => {
    await actingAs(renter); assert.equal(await publish(true),true)
    await admin(); await db.query("UPDATE public.rental_requests SET owner_confirmed_at=clock_timestamp() WHERE id=$1",[booking])
    assert.equal((await db.query("SELECT count(*)::int AS n FROM public.rental_live_locations")).rows[0].n,0)
    await actingAs(renter); assert.equal(await publish(true),false)
    await actingAs(owner); assert.equal((await get()).length,0)
  })
  await check("booking window, cancellation and inactive owner deny new share", async () => {
    await admin(); await db.query("UPDATE public.rental_requests SET owner_confirmed_at=null,end_time=clock_timestamp()-interval '1 second' WHERE id=$1",[booking])
    await actingAs(renter); assert.equal(await publish(true),false)
    await admin(); await db.query("UPDATE public.rental_requests SET end_time=clock_timestamp()+interval '1 hour',status='cancelled' WHERE id=$1",[booking])
    await actingAs(renter); assert.equal(await publish(true),false)
    await admin(); await db.query("UPDATE public.rental_requests SET status='accepted' WHERE id=$1",[booking])
    await db.query("UPDATE public.profiles SET active=false WHERE id=$1",[owner])
    await actingAs(renter); assert.equal(await publish(true),false)
  })
  console.log(`PASS ${count}/10 PostgreSQL contract checks (isolated scaffold; no staging/prod writes)`)
} finally {
  await db.close()
}
