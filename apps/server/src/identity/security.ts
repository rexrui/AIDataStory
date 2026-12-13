import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const opts = {N:32768,r:8,p:3,maxmem:64*1024*1024};
const tokenPattern = /^[a-f0-9]{64}$/;
export const sessionAge = 7*24*60*60;
export const randomToken = () => randomBytes(32).toString('hex');
export const digest = (value:string) => createHash('sha256').update(value).digest('hex');
export const csrfFor = (value:string) => createHmac('sha256',value).update('aidatastory/form/v1').digest('hex');
export const equalHex = (a:string,b:string) => tokenPattern.test(a) && tokenPattern.test(b) && timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
export function sessionToken(cookie = '') {
  const matches = cookie.split(';').map(s=>s.trim()).filter(s=>s.startsWith('ads_session='));
  const token = matches.length===1 ? matches[0].slice('ads_session='.length) : '';
  return tokenPattern.test(token) ? token : '';
}
export const setSessionCookie = (token:string, secure:boolean) => `ads_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token?sessionAge:0}${secure?'; Secure':''}`;
function derive(password:string,salt:string) {
  return new Promise<Buffer>((resolve,reject)=>scrypt(password,Buffer.from(salt,'hex'),32,opts,(err,key)=>err?reject(err):resolve(key)));
}
export async function hashPassword(password:string) {
  const salt=randomBytes(16).toString('hex');
  return `scrypt-v1:${salt}:${(await derive(password,salt)).toString('hex')}`;
}
export async function checkPassword(password:string, stored?:string) {
  const [,salt,hash]=(stored??'').split(':');
  const valid=Boolean(stored?.startsWith('scrypt-v1:') && /^[a-f0-9]{32}$/.test(salt??'') && tokenPattern.test(hash??''));
  const candidate=(await derive(password,valid?salt:'a'.repeat(32))).toString('hex');
  return valid && equalHex(candidate,hash);
}
