import assert from 'node:assert/strict';

// Change the OS preference, including while an editor has unsaved changes.
export async function checkLight(page,colorScheme){
 await page.emulateMedia({colorScheme});
 assert.equal(await page.locator('[data-theme-choice],.theme-switch').count(),0);
 assert.deepEqual(await page.evaluate(()=>[
  document.documentElement.dataset.theme,
  getComputedStyle(document.documentElement).colorScheme.split(' ').sort(),
  getComputedStyle(document.body).colorScheme.split(' ').sort(),
  getComputedStyle(document.body).backgroundColor
 ]),['light',['light','only'],['light','only'],'rgb(245, 248, 250)']);
}
