import {execFileSync,spawn} from 'node:child_process';
import {reviewServer} from './gateway.js';
const ts=(...args)=>JSON.parse(execFileSync('tailscale',args,{encoding:'utf8'}));
const dns=ts('status','--json').Self.DNSName.replace(/\.$/,'');
const port=8443;
if(ts('serve','status','--json')?.TCP?.[port])throw Error('Serve port already in use');
const server=reviewServer(`https://${dns}:${port}`);
server.listen(18787,'127.0.0.1',()=>{
  const child=spawn('tailscale',['serve','--https='+port,'http://127.0.0.1:18787'],{stdio:'inherit'});
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>child.kill('SIGINT'));
  child.once('exit',code=>{server.close();process.exitCode=code??0});
});
