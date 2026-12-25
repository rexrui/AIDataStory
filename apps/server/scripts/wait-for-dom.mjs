// Poll from the test process: some browser versions implement waitForFunction
// using eval in page context, which is intentionally blocked by our CSP.
export async function waitForDom(page,predicate,arg){
 const deadline=Date.now()+10000;
 do{
  if(await page.evaluate(predicate,arg))return;
  await page.waitForTimeout(50);
 }while(Date.now()<deadline);
 throw new Error('Timed out waiting for '+predicate);
}
