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
  const toggle=page.locator('#theme-toggle');
  await expect(toggle).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 });
}
