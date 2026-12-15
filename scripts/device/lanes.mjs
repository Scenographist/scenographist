// Reuse the existing discovery and assignment validators, never a second test inventory.
import {spawnSync} from 'node:child_process';
import {writeFileSync,appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {listed,checkPartition,planOf} from '../e2e-shards.mjs';
export function checkLanes(all,ordinary,packet){
  const partition=checkPartition(all,[ordinary,packet]);
  const expected=all.filter(t=>/(^|\/)device-packet\.spec\.ts$/.test(t.file));
  const onlyPacket=packet.length>0&&packet.every(t=>expected.some(e=>e.id===t.id));
  const noneInOrdinary=ordinary.every(t=>!/(^|\/)device-packet\.spec\.ts$/.test(t.file));
  return {...partition,ok:partition.ok&&onlyPacket&&noneInOrdinary&&packet.length===expected.length,onlyPacket,noneInOrdinary};
}
function discover(config){
  const env={...process.env,DEVICE_PACKET:'1'};delete env.DEVICE_PACKET_ONLY;delete env.PWTEST_SHARD_WEIGHTS;
  const result=spawnSync(process.execPath,['node_modules/@playwright/test/cli.js','test','--config',config,'--list','--reporter=json'],{env,encoding:'utf8',maxBuffer:32*1024*1024});
  if(result.status!==0)throw new Error(`Discovery failed for ${config}`);
  return listed(JSON.parse(result.stdout));
}
export function lanePlan(packet){return planOf([packet]);}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [flag,path]=process.argv.slice(2);if(flag!==undefined&&(flag!=='--plan'||!path))throw new Error('Usage: lanes.mjs [--plan path]');
  const all=discover('playwright.inventory.config.ts'),ordinary=discover('playwright.config.ts'),packet=discover('playwright.device.config.ts');
  const result=checkLanes(all,ordinary,packet);console.log(JSON.stringify(result));
  if(result.ok&&path)writeFileSync(path,JSON.stringify(lanePlan(packet))+'\n');
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,`Device lane partition:${result.ok?'exact':'BROKEN'}; ordinary${ordinary.length}, packet${packet.length}. SOFTWARE only, no physical acceptance.\n`);
  if(!result.ok)process.exitCode=1;
}
