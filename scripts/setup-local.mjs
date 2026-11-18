import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {log} from 'node:console';
if(existsSync('.env')) {
  log('Existing .env retained; no settings or secrets were overwritten.');
} else {
  const template=readFileSync('.env.example','utf8');
  writeFileSync('.env',template.replace(/^AUTH_TOKEN_SECRET=$/m,`AUTH_TOKEN_SECRET=${randomBytes(32).toString('hex')}`),{flag:'wx',mode:0o600});
  log('Created ignored .env with local-only defaults and a private random authentication secret.');
}
