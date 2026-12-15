import {defineConfig} from '@playwright/test';
import base from './playwright.config';
/** Discovery reference only: proves the default/device configs omit no cases. */
export default defineConfig({...base,testIgnore:[]});
