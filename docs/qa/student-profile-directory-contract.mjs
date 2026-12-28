// Isolated PostgreSQL/WASM execution of the actual profile-view migration.
// PROFILE_PG_MODULE=/absolute/path/to/pglite/dist/index.js node docs/qa/student-profile-directory-contract.mjs
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
const { PGlite } = await import(process.env.PROFILE_PG_MODULE || "@electric-sql/pglite")
const db = new PGlite()
const id = n => `00000000-0000-4000-8000-00000000000${n}`
const [owner,renter,other,pending,adminId] = [1,2,3,4,5].map(id)
let count = 0
async function check(label, fn) { await fn(); count++; console.log("PASS", label) }
async function actingAs(user="", elevated=false) {
  await db.exec("RESET ROLE; SET ROLE authenticated")
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false),set_config('test.admin_session',$2,false)",[user, elevated ? "on":"off"])
}
async function root() { await db.exec("RESET ROLE") }
const profile = async (user) => (await db.query("SELECT * FROM public.public_profiles WHERE id=$1",[user])).rows[0]
const dir = async () => (await db.query("SELECT id FROM public.public_profiles")).rows
const migration = name => readFileSync("supabase/migrations/"+name,"utf8")
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY,full_name text,university_name text,avatar_url text,bio text,role text,
      verification_status text,registration_status text,created_at timestamptz DEFAULT now(),phone text,phone_number text,upi_id text);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION public.has_active_admin_session() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
      SELECT coalesce(current_setting('test.admin_session',true),'')='on' AND EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='admin') $$;
    CREATE TYPE public.ride_request_status AS ENUM ('accepted','pending','completed','cancelled');
    CREATE TABLE public.rental_requests(id uuid PRIMARY KEY,owner_id uuid,renter_id uuid,status text,payment_status text);
    CREATE TABLE public.rides(id uuid PRIMARY KEY,driver_id uuid);
    CREATE TABLE public.ride_requests(id uuid PRIMARY KEY,ride_id uuid,passenger_id uuid,status public.ride_request_status,payment_status text);
    CREATE TABLE public.carry_requests(id uuid PRIMARY KEY,requester_id uuid,assigned_carrier_id uuid,status text,payment_status text);
  `)
  await db.exec(migration("20261211103001_fix_feed_profile_visibility_helper.sql").split("DROP POLICY")[0])
  const original = migration("20261206230001_s2_reconcile_and_close_gaps.sql")
  await db.exec(original.slice(original.indexOf("CREATE OR REPLACE VIEW public.public_profiles AS"), original.indexOf("GRANT SELECT ON public.public_profiles TO authenticated, anon;")+"GRANT SELECT ON public.public_profiles TO authenticated, anon;".length))
  const file=readdirSync("supabase/migrations").find(x=>x.endsWith("_restrict_student_profile_directory.sql"))
  assert.ok(file); await db.exec(migration(file))
  for (const [user,name,role,verification,registration] of [[owner,"Owner","student","verified","approved"],[renter,"Renter","student","verified","approved"],[other,"Other","student","verified","approved"],[pending,"Pending","student","pending","pending"],[adminId,"Admin","admin","pending","approved"]]) {
    await db.query("INSERT INTO public.profiles(id,full_name,role,verification_status,registration_status,phone,upi_id) VALUES($1,$2,$3,$4,$5,$6,$7)",[user,name,role,verification,registration,"0000000001",name+"@example"])
  }
  await check("guest directory denied even if anon had an old grant; null UID sees no rows",async()=>{
    await db.exec("SET ROLE anon"); await assert.rejects(dir,/permission denied/i)
    await actingAs(); assert.deepEqual(await dir(),[])
  })
  await check("pending student reads own onboarding contact but no peers",async()=>{
    await actingAs(pending); assert.equal((await dir()).length,1); assert.equal((await profile(pending)).phone,"0000000001"); assert.equal(await profile(owner),undefined)
  })
  await check("verified student sees peer metadata without phone/UPI",async()=>{
    await actingAs(renter); const p=await profile(owner); assert.equal(p.full_name,"Owner"); assert.equal(p.phone,null); assert.equal(p.upi_id,null)
  })
  await check("admin must elevate to see other students' private details",async()=>{
    await actingAs(adminId); assert.equal((await dir()).length,1)
    await actingAs(adminId,true); assert.equal((await dir()).length,5); assert.equal((await profile(owner)).phone,"0000000001")
    await actingAs(other,true); assert.equal((await profile(owner)).phone,null)
  })
  for (const [table,status,settle] of [["rental_requests","accepted","completed"],["ride_requests","accepted","completed"],["carry_requests","in_transit","delivered"]]){
    await root()
    if(table==="ride_requests"){
      await db.query("INSERT INTO public.rides VALUES($1,$2)",[id(8),owner])
      await db.query("INSERT INTO public.ride_requests VALUES($1,$2,$3,$4,'unpaid')",[id(9),id(8),renter,status])
    } else await db.query(`INSERT INTO public.${table} VALUES($1,$2,$3,$4,'unpaid')`,[id(9),owner,renter,status])
    await check(table+" accepted phone gated by both standing checks; preserves outstanding UPI",async()=>{
      await actingAs(renter); let p=await profile(owner); assert.equal(p.phone,"0000000001"); assert.equal(p.phone_number,p.phone); assert.equal(p.upi_id,"Owner@example")
      await actingAs(other); p=await profile(owner); assert.equal(p.phone,null); assert.equal(p.upi_id,null)
      await root(); await db.query("UPDATE public.profiles SET verification_status='rejected' WHERE id=$1",[owner])
      await actingAs(renter); p=await profile(owner); assert.equal(p.phone,null); assert.equal(p.upi_id,"Owner@example")
      await root(); await db.query("UPDATE public.profiles SET verification_status='verified' WHERE id=$1",[owner])
      await db.query(`UPDATE public.${table} SET status=$1`,[settle])
      await actingAs(renter); p=await profile(owner); assert.equal(p.phone,null); assert.equal(p.upi_id,"Owner@example")
      await root(); await db.exec(`UPDATE public.${table} SET payment_status='settled'`)
      await actingAs(renter); p=await profile(owner); assert.equal(p.upi_id,null)
    })
    await root(); await db.exec(`DELETE FROM public.${table}`)
  }
  console.log(`Student directory database contract: ${count} checks passed`)
} finally { await db.close() }
