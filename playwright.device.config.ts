import {defineConfig} from '@playwright/test';
import base from './playwright.config';
/** Software/emulation validation only. Genuine device records are a separate gate. */
export default defineConfig({...base,testIgnore:[],testMatch:['**/device-packet.spec.ts'],
  shard:{current:1,total:1},
  outputDir:'test-results/device-software',
  reporter:[['list'],['json',{outputFile:'test-results/device-software-results.json'}]],
});
