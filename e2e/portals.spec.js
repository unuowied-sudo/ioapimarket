import { test, expect } from '@playwright/test';
const portals=[
 {path:'/',title:'IO API Market — Marketing Control Center'},
 {path:'/marketplace.html',title:'IO API Market — API Storefront'},
 {path:'/seller.html',title:'Seller workspace — IO API Market'},
 {path:'/owner.html',title:'Owner console — IO API Market'}
];
for(const portal of portals){
 test(`loads ${portal.path} and switches themes`,async({page})=>{
  const response=await page.goto(portal.path);
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(portal.title);
  await expect(page.locator('h1').first()).toBeVisible();
  await expect(page.locator('header .brand')).toContainText('IO');
  await expect(page.locator('header .brand')).toContainText('API');
  await expect(page.locator('header .brand')).toContainText('Market');
  const menu=page.locator('.app-menu');
  await menu.locator('summary').click();
  const menuBox=await menu.locator('.menu-panel').boundingBox();
  expect(menuBox?.width).toBeLessThanOrEqual(260);
  if(portal.path==='/'){
   await expect(menu.locator('a')).toHaveCount(0);
   await expect(menu.locator('#logout')).toHaveCount(0);
   await expect(menu.locator('.current-account')).toHaveCount(0);
   await expect(menu.locator('.theme-toggle')).toHaveCount(1);
   await expect(page.locator('.inbox-menu')).toHaveCount(0);
  }else{
   const inboxBox=await page.locator('.inbox-panel').evaluate(el=>getComputedStyle(el).width);
   expect(Number.parseFloat(inboxBox)).toBeLessThanOrEqual(218);
   const inboxTrigger=await page.locator('.inbox-trigger').boundingBox();
   expect(inboxTrigger?.width).toBeLessThanOrEqual(34);
  }
  const toggle=page.locator('#theme-toggle');
  await expect(toggle).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  if(portal.path==='/seller.html'){
   const stats=page.locator('.connect-overview .stats-panel');
   await expect(stats).toBeVisible();
   await expect.poll(()=>stats.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(23, 23, 27)');
   await expect.poll(()=>stats.evaluate(el=>getComputedStyle(el).borderTopColor)).toBe('rgb(48, 48, 54)');
  }
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 });
}

test('buyer and seller menus show only their own account marker',async({page})=>{
 for(const [path,role] of [['/marketplace.html','Buyer'],['/seller.html','Seller']]){
  await page.goto(path);
  const menu=page.locator('.app-menu');
  await menu.locator('summary').click();
  await expect(menu.locator('.menu-account-type')).toHaveText(role+' account');
  await expect(menu.getByRole('link',{name:'Admin'})).toHaveCount(0);
  await expect(menu.getByRole('link',{name:'Owner'})).toHaveCount(0);
  await expect(menu.getByRole('link',{name:'Buyer'})).toHaveCount(0);
  await expect(menu.getByRole('link',{name:'Seller'})).toHaveCount(0);
 }
});
