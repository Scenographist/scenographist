/** Local-only workerd/D1 benchmark. No provider bindings, credentials or remote APIs. */
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { cpus } from "node:os";
import { parse } from "smol-toml";
import { readD1Migrations } from "@cloudflare/vitest-pool-workers";

const root=resolve(import.meta.dirname,"..");
const source=await build({
  stdin:{contents:`
    import {Hono} from 'hono';
    import {telemetry} from './worker/middleware/telemetry';
    import {onError} from './worker/lib/errors';
    const baseline=new Hono().get('/api/projects',c=>c.json({ok:true}));
    const observed=new Hono().use('/api/*',telemetry).get('/api/projects',c=>c.json({ok:true}));
    observed.onError(onError);
    export default {fetch(request,env,ctx){
      return (request.headers.get('x-benchmark-mode')==='baseline'?baseline:observed).fetch(request,env,ctx);
    }};
  `,resolveDir:root,sourcefile:"telemetry-benchmark-worker.ts",loader:"ts"},
  bundle:true,write:false,format:"esm",platform:"browser",target:"es2022",
});
const config=parse(await readFile(resolve(root,"wrangler.toml"),"utf8"));
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:source.outputFiles[0].text,
  compatibilityDate:String(config.compatibility_date),compatibilityFlags:["nodejs_compat"],d1Databases:["DB"]}));
const median=(values:number[])=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const iterations=200,warmup=30,rounds=3;
try {
  const db=await mf.getD1Database("DB");
  for(const migration of await readD1Migrations(resolve(root,"migrations"))) {
    await db.batch(migration.queries.map(query=>db.prepare(query)));
  }
  const url=new URL("/api/projects",await mf.ready);
  async function one(mode:"baseline"|"enabled") {
    const start=performance.now();
    const response=await fetch(url,{headers:{"x-benchmark-mode":mode}});
    await response.arrayBuffer();
    if(response.status!==200)throw new Error("Benchmark request failed");
    return performance.now()-start;
  }
  for(let i=0;i<warmup;i++){await one("baseline");await one("enabled");}
  const measurements=[];
  for(let round=0;round<rounds;round++) {
    const baseline:number[]=[],enabled:number[]=[],paired:number[]=[];
    for(let i=0;i<iterations;i++) {
      let a:number,b:number;
      if((i+round)%2===0){a=await one("baseline");b=await one("enabled");}
      else {b=await one("enabled");a=await one("baseline");}
      baseline.push(a);enabled.push(b);paired.push(b-a);
    }
    measurements.push({round:round+1,baselineP50Ms:median(baseline),enabledP50Ms:median(enabled),
      addedP50Ms:median(enabled)-median(baseline),pairedAddedP50Ms:median(paired)});
  }
  const expected=warmup+rounds*iterations;
  let recorded=0;
  for(let attempt=0;attempt<50;attempt++) {
    recorded=Number((await db.prepare("SELECT sum(count) n FROM request_rollups").first<{n:number}>())?.n??0);
    if(recorded===expected)break;
    await new Promise(done=>setTimeout(done,50));
  }
  if(recorded!==expected)throw new Error("Benchmark background counts did not reconcile");
  const addedP50Ms=median(measurements.map(m=>m.addedP50Ms));
  const report={scope:"Local HTTP round trip to real workerd and local D1; response body fully consumed; external Node clock",
    node:process.version,hardware:cpus()[0]?.model,iterationsPerRound:iterations,warmupPairs:warmup,rounds,
    backgroundRequestsRecorded:recorded,measurements,addedP50Ms,targetMs:5,meetsLocalTarget:addedP50Ms<5,
    limitations:"Synthetic projects handler, loopback, warm runtime, no production/network/provider or physical mobile claim"};
  if(process.argv[2]){const file=resolve(process.argv[2]);await mkdir(dirname(file),{recursive:true});await writeFile(file,JSON.stringify(report,null,2)+"\n");}
  console.log(JSON.stringify(report,null,2));
  if(!report.meetsLocalTarget)process.exitCode=1;
} finally {await mf.dispose();}
