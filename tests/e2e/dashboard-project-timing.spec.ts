import {expect,test} from '@playwright/test';
import {fixtureOwner} from './fixture-auth';
// Evidence for #514, not a product-default decision. A deliberately short
// brief allows us to observe both selections without creating/quoting a run.
test('records early new-project selection and loaded latest-project selection while preserving the owner decision',async({page,context})=>{
 await fixtureOwner(context,'b1-project-timing');
 const project=await (await context.request.post('/api/projects',{data:{title:'Existing recent project',category:'stage-design',chatType:'concept'}})).json();
 let release!:()=>void;const held=new Promise<void>(r=>release=r);
 await page.route('**/api/projects',async route=>{if(route.request().method()!=='GET')return route.continue();const response=await route.fetch();await held;await route.fulfill({response});});
 const writes:string[]=[];page.on('request',r=>{if(r.method()!=='GET' && new URL(r.url()).pathname.startsWith('/api/'))writes.push(new URL(r.url()).pathname);});
 try{
 await page.goto('/dashboard');const brief=page.getByRole('textbox',{name:'Brief',exact:true});await brief.fill('Hall');await brief.press('ControlOrMeta+Enter');
 const sheet=page.getByRole('dialog',{name:'New scene'});await expect(sheet.getByRole('combobox',{name:'Project',exact:true})).toHaveValue('new');
 await expect(sheet.getByRole('option',{name:'New project: Hall',exact:true})).toBeAttached();await page.keyboard.press('Escape');
 release();await expect(page.getByRole('region',{name:'Brief',exact:true}).getByRole('combobox',{name:'Project',exact:true})).toHaveValue(project.id);
 await brief.focus();await brief.press('ControlOrMeta+Enter');await expect(sheet.getByRole('combobox',{name:'Project',exact:true})).toHaveValue(project.id);
 expect(writes).toEqual([]);
 }finally{release();}
});
