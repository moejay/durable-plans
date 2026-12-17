import {execFileSync} from 'node:child_process';
import {grant,revoke} from './access.js';
const [action,name]=process.argv.slice(2);
if(!name||!['grant','revoke'].includes(action))throw Error('node invite.js grant|revoke NAME');
if(action==='revoke'){
  revoke(name);console.log(`Revoked ${name} and removed its configuration exports.`);
}else{
  const dns=JSON.parse(execFileSync('tailscale',['status','--json'],{encoding:'utf8'})).Self.DNSName.replace(/\.$/,'');
  const routes=JSON.parse(execFileSync('ip',['-j','-4','route','get','192.168.1.1'],{encoding:'utf8'}));
  const host=process.env.LAN_IP||routes[0].prefsrc;
  console.log(grant(name,{lan:`http://${host}:8788`,tailnet:`https://${dns}:8443`}));
}
