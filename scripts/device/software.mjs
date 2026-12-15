// Explicit software lane. No physical-record/release claim can come from this command.
import {spawnSync} from 'node:child_process';
if(process.env.DEVICE_PACKET_ONLY)throw new Error('The software lane must discover the complete packet; use Playwright grep for focused local work');
if(process.env.CI&&(process.env.DEVICE_PACKET_COLD||process.env.DEVICE_PACKET_WARM))throw new Error('CI must keep original packet repeat counts');
console.log('Device packet SOFTWARE/EMULATION validation; not physical or listening acceptance.');
const result=spawnSync(process.execPath,['node_modules/@playwright/test/cli.js','test','--config=playwright.device.config.ts',...process.argv.slice(2)],{
  stdio:'inherit',env:{...process.env,DEVICE_PACKET:'1'},
});
process.exitCode=result.status??1;
