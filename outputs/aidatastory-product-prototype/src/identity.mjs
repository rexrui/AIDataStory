import {buildCatalog} from './data.mjs';
export const TOPIC_SETTINGS_KEY='aidatastory-topic-settings-v1';
export function readRole(value){return value==='admin'?'admin':value==='member'||value==='on'?'member':'guest';}
export const canManageTopics=role=>role==='admin';
const roleNames={guest:'访客',member:'普通用户',admin:'系统管理员'};
export function mountRoleMenu(trigger,dialog,{getRole,changeRole,openSettings,openTopics}){
 const element=id=>dialog.querySelector('#'+id);
 const settings=element('role-settings'),topics=element('role-topics');
 const buttons=Object.fromEntries(Object.keys(roleNames).map(role=>[role,element('role-'+role)]));
 trigger.onclick=()=>{
  if(dialog.open)return;
  const role=getRole();
  element('role-current').textContent='当前身份：'+roleNames[role];
  for(const [value,button] of Object.entries(buttons)){
   button.disabled=value===role;
  }
  settings.hidden=role==='guest';topics.hidden=!canManageTopics(role);
  dialog.showModal();
 };
 for(const [value,button] of Object.entries(buttons))button.onclick=()=>{
  if(!dialog.open||getRole()===value)return;
  dialog.close();changeRole(value);
 };
 settings.onclick=()=>{
  if(!dialog.open||getRole()==='guest')return;
  dialog.close();openSettings();
 };
 topics.onclick=()=>{
  if(!dialog.open||!canManageTopics(getRole()))return;
  dialog.close();openTopics();
 };
}
export function writeTopics(role,storage,settings){
 if(!canManageTopics(role))throw new Error('仅系统管理员可以管理主题。');
 const catalog=buildCatalog(settings);
 storage.setItem(TOPIC_SETTINGS_KEY,JSON.stringify(settings));
 return catalog;
}
