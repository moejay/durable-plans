// Gateway identities are independent of the local per-review agent keys.
import {createHash, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const root=join(homedir(),'.config','durable-plans');
const keys=join(root,'keys'), invites=join(root,'invites');
const reviews=new URL('./.share/',import.meta.url);
const label=/^[a-z0-9][a-z0-9_-]{0,39}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest=token=>createHash('sha256').update(token).digest();
const write=(path,data)=>writeFileSync(path,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
const locations=name=>{
  if(!label.test(name))throw Error('Use 1–40 lowercase letters, digits, underscores or hyphens.');
  return {key:join(keys,name+'.json'),lan:join(invites,name+'-lan.json'),tailnet:join(invites,name+'-tailnet.json')};
};
export function grant(name,origins){
  const files=locations(name);
  for (const dir of [root,keys,invites])mkdirSync(dir,{recursive:true,mode:0o700});
  if(Object.values(files).some(existsSync))throw Error('Label already exists. Use a different name or revoke first.');
  const token=`dp_${name}.${randomBytes(32).toString('base64url')}`;
  const owner=randomUUID();
  for(const network of ['lan','tailnet']){
    write(files[network],{mcpServers:{'durable-plans':{type:'http',url:origins[network]+'/mcp',headers:{Authorization:'Bearer '+token}}}});
  }
  write(files.key,{owner,hash:digest(token).toString('hex')});
  return {lan:files.lan,tailnet:files.tailnet};
}
export function revoke(name){
  const files=locations(name);
  for(const f of Object.values(files))if(existsSync(f))unlinkSync(f);
}
export function authenticate(header){
  const match=/^Bearer (dp_([a-z0-9][a-z0-9_-]{0,39})\.[A-Za-z0-9_-]{43})$/i.exec(header||'');
  if(!match)return null;
  try{
    const {owner,hash}=JSON.parse(readFileSync(locations(match[2]).key,'utf8'));
    return timingSafeEqual(digest(match[1]),Buffer.from(hash,'hex'))&&uuid.test(owner)?owner:null;
  }catch{return null}
}
export function register(id,owner){
  if(!uuid.test(id)||!uuid.test(owner))throw Error('Invalid review');
  mkdirSync(reviews,{mode:0o700,recursive:true});
  write(new URL(id+'.json',reviews),{owner});
}
export function ownerOf(id){
  if(typeof id!=='string'||!uuid.test(id))return null;
  try{return JSON.parse(readFileSync(new URL(id+'.json',reviews),'utf8')).owner || null}catch{return null}
}
