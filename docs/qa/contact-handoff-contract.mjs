// Local only: real SQL migrations against an isolated PostgreSQL/WASM fixture.
// CONTACT_PG_MODULE=/absolute/path/to/pglite/dist/index.js node docs/qa/contact-handoff-contract.mjs
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
const { PGlite } = await import(process.env.CONTACT_PG_MODULE || "@electric-sql/pglite")
const db = new PGlite()
const id = n => `00000000-0000-4000-8000-00000000000${n}`
const [owner, renter, outsider, booking, ride, rideRequest, carry] = [1,2,3,4,5,6,7].map(id)
const migration = name => readFileSync("supabase/migrations/" + name, "utf8")
let count = 0
async function check(label, fn) { await fn(); count++; console.log("PASS", label) }
async function actingAs(user = "") {
  await db.exec("RESET ROLE; SET ROLE authenticated")
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [user])
}
async function admin() { await db.exec("RESET ROLE") }
const get = async (service, request) => (await db.query("SELECT * FROM public.get_accepted_contact($1,$2)", [service, request])).rows
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY,full_name text,phone_number text,email text,
      verification_status text,registration_status text);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE TABLE public.rental_requests(id uuid PRIMARY KEY, owner_id uuid,renter_id uuid,status text);
    CREATE TABLE public.rides(id uuid PRIMARY KEY,driver_id uuid);
    CREATE TABLE public.ride_requests(id uuid PRIMARY KEY,ride_id uuid,passenger_id uuid,status text);
    CREATE TABLE public.carry_requests(id uuid PRIMARY KEY,requester_id uuid,assigned_carrier_id uuid,status text);
  `)
  await db.exec(migration("20261211103001_fix_feed_profile_visibility_helper.sql").split("DROP POLICY")[0])
  await db.exec(migration("20261121000003_contact_reveal_rpc.sql"))
  // Reproduce the pre-existing direct anon grant observed on staging.
  await db.exec("GRANT EXECUTE ON FUNCTION public.get_accepted_contact(text,uuid) TO anon")
  const file = readdirSync("supabase/migrations").find(x => x.endsWith("_harden_contact_handoff.sql"))
  assert.ok(file)
  await db.exec(migration(file))
  await db.query("INSERT INTO public.profiles(id,full_name,phone_number,email,verification_status,registration_status) VALUES ($1,'Owner','0000000001','owner@example.invalid','verified','approved'),($2,'Renter','0000000002',null,'verified','approved'),($3,'Outsider',null,null,'verified','approved')",[owner,renter,outsider])
  await db.query("INSERT INTO auth.users VALUES($1,'renter@example.invalid')",[renter])
  await db.query("INSERT INTO public.rental_requests VALUES($1,$2,$3,'accepted')",[booking,owner,renter])
  await db.query("INSERT INTO public.rides VALUES($1,$2)",[ride,owner])
  await db.query("INSERT INTO public.ride_requests VALUES($1,$2,$3,'accepted')",[rideRequest,ride,renter])
  await db.query("INSERT INTO public.carry_requests VALUES($1,$2,$3,'accepted')",[carry,owner,renter])
  const services = [["rental",booking,"rental_requests",["accepted","active","completed"]],["ride",rideRequest,"ride_requests",["accepted","completed"]],["carry",carry,"carry_requests",["accepted","in_transit","delivered","completed"]]]
  await check("anon explicitly denied; authenticated without UID returns nothing", async () => {
    await db.exec("SET ROLE anon")
    await assert.rejects(() => get("rental",booking),/permission denied/i)
    await actingAs(); assert.deepEqual(await get("rental",booking),[])
  })
  for (const [service, request, table, permitted] of services) {
    await check(service + ": each permitted state supports both participants only", async () => {
      for (const state of permitted) {
        await admin(); await db.query(`UPDATE public.${table} SET status=$1 WHERE id=$2`,[state,request])
        await actingAs(owner)
        const rows = await get(service,request)
        assert.deepEqual(rows,[{full_name:"Renter",phone:"0000000002",email:"renter@example.invalid"}])
        await actingAs(renter); assert.deepEqual(await get(service,request),[{full_name:"Owner",phone:"0000000001",email:"owner@example.invalid"}])
        await actingAs(outsider); assert.deepEqual(await get(service,request),[])
      }
    })
    await check(service + ": pending, cancelled, rejected and null fail closed", async () => {
      for (const state of ["pending","cancelled","rejected",null]) {
        await admin(); await db.query(`UPDATE public.${table} SET status=$1 WHERE id=$2`,[state,request])
        await actingAs(owner); assert.deepEqual(await get(service,request),[])
        await actingAs(renter); assert.deepEqual(await get(service,request),[])
      }
      await admin(); await db.query(`UPDATE public.${table} SET status='accepted' WHERE id=$1`,[request])
    })
  }
  await check("all service aliases unchanged; unknown service and missing request denied", async () => {
    await actingAs(owner)
    for (const [aliases,request] of [[["rent","RENTAL_REQUESTS"],booking],[["rides","carpool","ride_requests"],rideRequest],[["carry_requests","carry_item","carry_items"],carry]]) {
      for (const alias of aliases) assert.equal((await get(alias,request)).length,1)
    }
    assert.deepEqual(await get("unknown",booking),[])
    assert.deepEqual(await get("rental",id(9)),[])
  })
  await check("current standing enforced for caller and counterpart across all services", async () => {
    for (const [field,status,restore] of [["verification_status","rejected","verified"],["registration_status","pending","approved"]]) {
      await admin(); await db.query(`UPDATE public.profiles SET ${field}=$1 WHERE id=$2`,[status,renter])
      for (const [service,request] of services) {
        await actingAs(renter); assert.deepEqual(await get(service,request),[])
        await actingAs(owner); assert.deepEqual(await get(service,request),[])
      }
      await admin(); await db.query(`UPDATE public.profiles SET ${field}=$1 WHERE id=$2`,[restore,renter])
    }
  })
  await check("direct profile read remains denied", async () => {
    await actingAs(owner); await assert.rejects(() => db.query("SELECT * FROM public.profiles"),/permission denied/i)
  })
  console.log(`Contact handoff database contract: ${count} checks passed`)
} finally { await db.close() }
