// Input is already UTF-8 checked. Validate large files without creating a
// second UTF-16 string or a potentially much larger object graph.
export function validLargeJson(b:Buffer):boolean{
 let i=b[0]===239&&b[1]===187&&b[2]===191?3:0;
 function space(){while(b[i]===32||b[i]===10||b[i]===13||b[i]===9)i++;}
 function take(c:number){if(b[i]!==c)return false;i++;return true;}
 function string(){
  if(!take(34))return false;
  while(i<b.length){
   const c=b[i++];
   if(c===34)return true;
   if(c<32)return false;
   if(c===92){
    if(take(117)){
     for(let k=0;k<4;k++){
      const h=b[i++];
      if(!(h>=48&&h<=57||h>=65&&h<=70||h>=97&&h<=102))return false;
     }
    }else if(![34,47,92,98,102,110,114,116].includes(b[i++]))return false;
   }
  }
  return false;
 }
 function digits(){
  const start=i;
  while(b[i]>=48&&b[i]<=57)i++;
  return i>start;
 }
 function value(depth:number):boolean{
  if(depth>512)return false;
  space();
  const c=b[i];
  if(c===34)return string();
  if(c===123||c===91){
   i++;space();
   const end=c===123?125:93;
   if(take(end))return true;
   do{
    if(c===123){
     space();if(!string())return false;
     space();if(!take(58))return false;
    }
    if(!value(depth+1))return false;
    space();
   }while(take(44));
   return take(end);
  }
  if(take(116))return take(114)&&take(117)&&take(101);
  if(take(102))return take(97)&&take(108)&&take(115)&&take(101);
  if(take(110))return take(117)&&take(108)&&take(108);
  take(45);
  if(!take(48)&&!digits())return false;
  if(take(46)&&!digits())return false;
  if(take(101)||take(69)){
   if(!take(43))take(45);
   if(!digits())return false;
  }
  return true;
 }
 if(!value(0))return false;
 space();return i===b.length;
}
