'use strict';
// Only an authenticated snapshot goes into the hosting artifact. No dependencies.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const git = (...args) => execFileSync('git',args,{cwd:__dirname, maxBuffer:1048576}).toString().trim();
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const root = path.join(__dirname,'release');
const file = (name,limit) => {
  const info = fs.lstatSync(name);
  assert(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= limit, 'Unexpected file');
  return fs.readFileSync(name);
};
const publicKey = file(path.join(__dirname,'owner.jwk'),4096);
assert.equal(digest(publicKey),'4bf39027547d25c284364f859cce50e60ba8d0937cb4292bd83ff5ebe808dbc9','Unrecognized publisher');
const key = crypto.createPublicKey({key:JSON.parse(publicKey),format:'jwk'});
function validate(bytes, sig) {
  assert.equal(sig.length,256);
  assert(crypto.verify('sha256', bytes, {key,padding:crypto.constants.RSA_PKCS1_PADDING}, sig),'Invalid version signature');
  const m = JSON.parse(bytes);
  assert.equal(m.project,'naiwa-clocktower-2027');
  assert(Number.isSafeInteger(m.version) && m.version>0);
  return {version:m.version, checksum:digest(bytes), files:m.files};
}
const current = validate(file(path.join(root,'manifest.json'),65536),file(path.join(root,'signature.bin'),256));
assert(!fs.lstatSync(root).isSymbolicLink());
assert.deepEqual(fs.readdirSync(root).sort(),['manifest.json','signature.bin','web']);
const input=path.join(root,'web');
const names=Object.keys(current.files).sort();
// Let cached V006 and V007.1 pages load the pinned scripts they reference.
const legacy='clock-9I62VFRC.js';
const hasLegacy=current.version>=7 && names.includes(legacy);
const prior='clock-2GVWTU2I.js';
const hasPrior=current.version>=8 && names.includes(prior);
const programs=names.filter(n=>/^clock-[A-Z0-9]{8}\.js$/.test(n) && !(hasLegacy && n===legacy) && !(hasPrior && n===prior));
assert(names.includes('index.html') && programs.length===1);
if (current.version===7) assert(hasLegacy && names.includes('check.html') && names.length===22);
if (current.version===8) assert(hasLegacy && hasPrior && names.includes('check.html') && names.length===23);
if (current.version<7) assert(!names.includes('check.html'));
assert(names.length<=256);
for(const dir of [input,path.join(input,'assets')]) assert(fs.lstatSync(dir).isDirectory());
const files=fs.readdirSync(input).flatMap(n=>n==='assets'?fs.readdirSync(path.join(input,n)).map(a=>'assets/'+a):[n]);
assert.deepEqual(files.sort(),names);
const served = new Map();
let limit = 128*1024*1024;
for (const n of names) {
  assert(/^(?:index\.html|check\.html|clock-[A-Z0-9]{8}\.js|assets\/[a-z0-9-]+-[A-Z0-9]{8}\.(?:webp|png|glb))$/.test(n));
  const data=file(path.join(input,n),Math.min(limit,64*1024*1024));
  assert.equal(digest(data),current.files[n],'Modified file '+n);
  limit-=data.length;
  served.set(n,data);
}
if (hasLegacy) {
  assert.equal(digest(served.get(legacy)),'ad6b28db886896a5507702d30cb82d6d34a741db707b35131d64a89c02ba4bd1');
  const html=served.get('index.html').toString('utf8');
  assert(!html.includes(legacy) && html.includes('src="./'+programs[0]+'"'),'Invalid application entry');
  assert(html.includes('name="application-channel" content="release"'));
  if (hasPrior) {
    assert.equal(digest(served.get(prior)),'2d0cb0b97abc3b723f5fe4d2a1f093501dde65ada0f3d3d7e79a48105c10220d');
    assert(!html.includes(prior),'Previous script must not load on the updated page');
  }
  if (current.version===8) {
    assert(html.includes('name="application-revision" content="V007.2"'));
    assert(html.includes('name="application-version" content="2027.0-post.7.2"'));
    assert(served.get('check.html').toString('utf8').includes('content="V007.2-diagnostic"'));
  }
  if (current.version===7) {
    assert(html.includes('name="application-revision" content="V007.1"'));
    assert(served.get('check.html').toString('utf8').includes('content="V007.1-diagnostic"'));
  }
}
// Anchor the history at the original signed version. A rerun of an older
// workflow cannot republish a previously active version over a later one.
if (process.env.GITHUB_ACTIONS==='true') {
  assert.equal(process.env.GITHUB_REPOSITORY,'yshu061803-eng/starry-2027');
  assert.equal(process.env.GITHUB_REF,'refs/heads/main');
  assert.equal(git('rev-parse','refs/remotes/origin/main'),process.env.GITHUB_SHA,'Stale release');
}
assert.equal(git('rev-parse','--is-shallow-repository'),'false');
let latest = {version:1,checksum:'afbce07cafe769186477c97c17648e6891e76dd1ca312e22cadaf70af408c622'};
function advance(next) {
  assert(next.version>latest.version || (next.version===latest.version && next.checksum===latest.checksum),
         'Rollback or conflicting version');
  latest=next;
}
const history=git('rev-list','--first-parent','--reverse','HEAD','--','release/manifest.json');
for (const id of history.split('\n').filter(Boolean)) {
  const read=n=>execFileSync('git',['show',id+':release/'+n],{cwd:__dirname,maxBuffer:65536});
  // An invalid commit cannot deploy and must not prevent a subsequent repair.
  let signed;
  try { signed=validate(read('manifest.json'),read('signature.bin')); } catch { continue; }
  if(signed.version>latest.version)latest=signed;
}
advance(current);
if (process.argv.includes('--stage')) {
  const out=path.join(__dirname,'_site');
  fs.mkdirSync(out);
  fs.mkdirSync(path.join(out,'assets'));
  for(const [n,data] of served) fs.writeFileSync(path.join(out,n),data,{flag:'wx'});
}
console.log('Verified signed version '+current.version+', '+served.size+' public files.');
