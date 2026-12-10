// Exclusively in-memory. Never opens a production connection.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
const {PGlite}=await import(process.env.PGLITE_PACKAGE?pathToFileURL(process.env.PGLITE_PACKAGE).href:"@electric-sql/pglite");
const db=new PGlite();
const sql=(query,args=[])=>db.query(query,args);
try{
await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;create schema storage;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    create function auth.role() returns text language sql stable as $$select current_setting('app.role',true)$$;
    create table public.companies(id uuid primary key,name text);
    create table public.company_members(company_id uuid references companies on delete cascade,user_id uuid,role text);
    create function public.fl_is_admin(uuid) returns boolean language sql stable as $$select exists(select from public.company_members where company_id=$1 and user_id=auth.uid() and role='admin')$$;
    create function public.fl_profile_complete(uuid) returns boolean language sql stable as $$select true$$;
    create table public.company_invitations(company_id uuid references companies on delete cascade);
    create table public.company_member_profiles(company_id uuid references companies on delete cascade);
    create table public.company_clients(id uuid primary key,company_id uuid references companies on delete cascade);
    create table public.client_properties(id uuid primary key,company_id uuid references companies,client_id uuid references company_clients);
    create table public.flood_events(id uuid primary key,company_id uuid references companies,slug text,visibility text);
    create table public.pipeline_runs(id uuid primary key,event_id uuid references flood_events,status text);
    create table public.event_layers(event_id uuid references flood_events,kind text check(kind in ('image','geojson','raster')),
      source text,layer_type text,status text,storage_path text,bounds jsonb,
      constraint image_requires_bounds check(kind <> 'image' or status <> 'available' or bounds is not null));
    create table public.event_case_files(id uuid primary key,event_id uuid references flood_events,property_id uuid references client_properties);
    create table public.case_field_notes(case_id uuid references event_case_files);
    create table public.event_reports(id uuid primary key,event_id uuid references flood_events,company_id uuid references companies);
    create table storage.objects(bucket_id text,name text);
    `);
for(const name of ["021_road_documents.sql","022_company_lifecycle.sql"]){
    await db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
}
const [a,b,u,v,e,f,c,p,run]=Array.from({length:9},()=>randomUUID());
await sql("insert into companies(id,name) values($1,'Firma A'),($2,'Firma B')",[a,b]);
await sql("insert into company_members values($1,$2,'admin'),($3,$4,'admin')",[a,u,b,v]);
await sql("insert into flood_events values($1,$2,'eveniment-a','private')",[e,a]);
await sql("insert into company_clients values($1,$2)",[c,a]);
await sql("insert into client_properties values($1,$2,$3)",[p,a,c]);
await sql("insert into event_case_files values($1,$2,$3)",[f,e,p]);
await sql("insert into case_field_notes values($1)",[f]);
await assert.rejects(sql("insert into event_layers(kind,layer_type,status) values('image','satellite_image','available')"),/image_requires_bounds/);
await sql("insert into event_layers(event_id,kind,layer_type,status) values($1,'document','road_report_pdf','available')",[e]);
await sql("select set_config('app.uid',$1,false)",[u]);await sql("select set_config('app.role','authenticated',false)");
await assert.rejects(sql("select fl_set_company_archived($1,true)",[b]),/Acces refuzat/);
await sql("insert into pipeline_runs values($1,$2,'processing')",[run,e]);
await assert.rejects(sql("select fl_set_company_archived($1,true)",[a]),/procesări active/);
await sql("update pipeline_runs set status='ready'");
await sql("insert into storage.objects values('public-demo-layers','eveniment-a/road.pdf'),('public-demo-layers','public-example/road.pdf')");
await sql("select fl_set_company_archived($1,true)",[a]);
await assert.rejects(sql("insert into company_clients values($1,$2)",[randomUUID(),a]),/arhivată/);
await assert.rejects(sql("update company_clients set company_id=$1 where id=$2",[b,c]),/mutată/);
await sql("select fl_set_company_archived($1,false)",[a]);
await sql("select fl_set_company_archived($1,true)",[a]);
await assert.rejects(sql("select fl_begin_company_deletion($1,'firma a')",[a]),/denumirea exactă/);
await sql("select fl_begin_company_deletion($1,'Firma A')",[a]);
await assert.rejects(sql("select fl_set_company_archived($1,false)",[a]),/în curs/);
assert.equal((await sql("select has_function_privilege('authenticated','public.fl_finish_company_deletion(uuid)','EXECUTE') as allowed")).rows[0].allowed,false);
await sql("select set_config('app.role','service_role',false)");
await assert.rejects(sql("select fl_finish_company_deletion($1)",[a]),/nu este finalizată/);
assert.deepEqual((await sql("select * from fl_company_files($1)",[a])).rows,[{bucket:"public-demo-layers",object_name:"eveniment-a/road.pdf"}]);
await sql("delete from storage.objects where name='eveniment-a/road.pdf'");
await sql("select fl_finish_company_deletion($1)",[a]);
assert.deepEqual((await sql("select id from companies")).rows,[{id:b}]);
assert.equal((await sql("select * from case_field_notes")).rows.length,0);
assert.deepEqual((await sql("select name from storage.objects")).rows,[{name:"public-example/road.pdf"}]);
await assert.rejects(sql("insert into storage.objects values('public-demo-layers','eveniment-a/late.pdf')"),/arhivată/);
console.log("Migrations 021/022, bounds, permissions, archive, restoration, dependencies, storage isolation: passed");
}finally{await db.close();}
