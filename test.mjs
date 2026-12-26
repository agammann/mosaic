import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,symlink,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {inspect,html,writeReports} from './mosaic.mjs';

const asset=(id,extra={})=>({id,creator:'A',source_url:'https://example.com',license:'CC-BY-4.0',evidence:'captured license',sha256:'abc',...extra});
async function fixture(fn){const d=await mkdtemp(path.join(os.tmpdir(),'mosaic-'));try{await writeFile(path.join(d,'page.png'),'synthetic');return await fn(d)}finally{await rm(d,{recursive:true,force:true})}}

test('shared evidence is checked per credit and refreshed on the next scan', () => fixture(async d => {
  const expected = createHash('sha256').update('synthetic').digest('hex');
  const manifest = {
    assets: [
      asset('a',{evidence_path:'page.png',evidence_sha256:expected}),
      asset('b',{evidence_path:'page.png',evidence_sha256:'wrong'}),
      asset('c',{evidence_path:'page.png'})
    ],
    outputs: [{path:'page.png',assets:['a','b','c']}]
  };
  const statuses = async () => (await inspect(manifest,d,'game',d)).verification.map(v => v.evidence.status);
  assert.deepEqual(await statuses(), ['matched','hash-mismatch','missing-expected-hash']);
  await writeFile(path.join(d,'page.png'),'changed');
  assert.deepEqual(await statuses(), ['hash-mismatch','hash-mismatch','missing-expected-hash']);
}));

test('game lineage credits only shipped assets and exposes unknowns',()=>fixture(async d=>{const r=await inspect({assets:[asset('source'),asset('edit',{derived_from:['source']}),asset('unused')],outputs:[{path:'page.png',assets:['edit']},{path:'absent.png',assets:['unused']}]},d,'game');assert.deepEqual(r.credits.map(a=>a.id),['edit','source']);assert.match(r.warnings.join(),/missing output/)}));
test('book pages and output hash mismatch are visible',()=>fixture(async d=>{const r=await inspect({assets:[asset('a')],outputs:[{path:'page.png',page:3,assets:['a'],sha256:'wrong'}]},d,'book');assert.equal(r.outputs[0].page,3);assert.equal(r.outputs[0].status,'hash-mismatch')}));
test('unmapped files and incomplete evidence are visible',()=>fixture(async d=>{let r=await inspect({assets:[],outputs:[]},d,'game');assert.equal(r.outputs[0].status,'unmapped');r=await inspect({assets:[{id:'a'}],outputs:[{path:'page.png',assets:['a']}]},d,'book');assert.match(r.warnings.join(),/incomplete evidence/);assert.match(r.warnings.join(),/missing-path/)}));
test('cycles, missing references, traversal and duplicate paths fail',()=>fixture(async d=>{for(const m of [{assets:[asset('a',{derived_from:['a']})],outputs:[]},{assets:[],outputs:[{path:'page.png',assets:['x']}]},{assets:[asset('a')],outputs:[{path:'../page.png',assets:['a']}]},{assets:[asset('a')],outputs:[{path:'page.png',assets:['a']},{path:'page.png',assets:['a']}]}]) await assert.rejects(inspect(m,d,'game'))}));
test('HTML escapes declarations',()=>{assert.match(html({credits:[{id:'<script>'}],warnings:['<bad>']}),/&lt;script&gt;/)});
test('source, evidence and shipped bytes are compared to declared hashes',()=>fixture(async d=>{const hash=createHash('sha256').update('synthetic').digest('hex');const a=asset('a',{source_path:'page.png',sha256:hash,evidence_path:'page.png',evidence_sha256:hash});const m={assets:[a],outputs:[{path:'page.png',assets:['a'],sha256:hash}]};let r=await inspect(m,d,'game',d);assert.equal(r.outputs[0].status,'mapped');assert.equal(r.verification[0].source.status,'matched');assert.equal(r.verification[0].evidence.status,'matched');await writeFile(path.join(d,'page.png'),'changed');r=await inspect(m,d,'game',d);assert.equal(r.outputs[0].status,'hash-mismatch');assert.equal(r.verification[0].source.status,'hash-mismatch');assert.equal(r.verification[0].evidence.status,'hash-mismatch')}));
test('missing files, hashes and roots are explicit',()=>fixture(async d=>{const m={assets:[asset('a',{source_path:'missing',evidence_path:'page.png'})],outputs:[{path:'page.png',assets:['a']}]};let r=await inspect(m,d,'book',d);assert.equal(r.verification[0].source.status,'missing-file');assert.equal(r.verification[0].evidence.status,'missing-expected-hash');assert.equal(r.outputs[0].status,'missing-expected-hash');r=await inspect(m,d,'book');assert.equal(r.verification[0].source.status,'missing-root')}));

test('a directory in an evidence declaration becomes a report warning', () => fixture(async d => {
  await mkdir(path.join(d, 'records'));
  const hash = createHash('sha256').update('synthetic').digest('hex');
  const a = asset('a', {source_path:'page.png', sha256:hash, evidence_path:'records', evidence_sha256:hash});
  const report = await inspect({assets:[a], outputs:[{path:'page.png', assets:['a'], sha256:hash}]}, d, 'book', d);
  assert.equal(report.verification[0].source.status, 'matched');
  assert.deepEqual(report.verification[0].evidence, {path:'records', status:'not-regular-file'});
  assert.deepEqual(report.warnings, ['evidence not-regular-file: a']);
}));

test('a file in place of an evidence directory does not abort the scan', () => fixture(async d => {
  const a = asset('a', {evidence_path:'page.png/license.txt'});
  const report = await inspect({assets:[a], outputs:[{path:'page.png', assets:['a']}]}, d, 'game', d);
  assert.equal(report.verification[0].evidence.status, 'missing-file');
  assert.ok(report.warnings.includes('evidence missing-file: a'));
}));

test('blank and non-string declarations require review even when hashes match', () => fixture(async d => {
  const hash = createHash('sha256').update('synthetic').digest('hex');
  const a = asset('a', {creator:'   ', source_url:23, evidence:' ', source_path:'page.png', sha256:hash, evidence_path:'page.png', evidence_sha256:hash});
  const report = await inspect({assets:[a], outputs:[{path:'page.png', assets:['a'], sha256:hash}]}, d, 'game', d);
  assert.deepEqual(report.warnings, ['incomplete evidence: a']);
  assert.equal(report.credits[0].creator, a.creator);
  assert.match(html(report), /Creator unknown/);
  assert.match(html(report), /Source: unknown/);
}));
test('source and evidence paths reject traversal and absolute or drive paths',()=>fixture(async d=>{for(const bad of ['../secret','/absolute','C:/secret','a\\b','a/../b']) {const m={assets:[asset('a',{source_path:bad})],outputs:[{path:'page.png',assets:['a']}]};await assert.rejects(inspect(m,d,'game',d),/Invalid input path/);m.assets[0].source_path='page.png';m.assets[0].evidence_path=bad;await assert.rejects(inspect(m,d,'game',d),/Invalid input path/)}}));
test('symlink sources and shipped files are rejected',async t=>fixture(async d=>{const src=await mkdtemp(path.join(os.tmpdir(),'mosaic-src-'));try{await mkdir(path.join(src,'actual'));await writeFile(path.join(src,'actual','source'),'source');try{await symlink(path.join(src,'actual'),path.join(src,'link'),'junction')}catch(e){if(['EPERM','EACCES'].includes(e.code)){t.skip('symlink creation unavailable');return}throw e}const m={assets:[asset('a',{source_path:'link/source'})],outputs:[{path:'page.png',assets:['a']}]};await assert.rejects(inspect(m,d,'game',src),/Symlink/);await symlink(path.join(src,'actual'),path.join(d,'link'),'junction');await assert.rejects(inspect({assets:[],outputs:[]},d,'game',src),/Symlink/)}finally{await rm(src,{recursive:true,force:true})}}));
test('existing JSON or HTML reports and manifest collisions preserve both files',async()=>{const d=await mkdtemp(path.join(os.tmpdir(),'mosaic-out-'));try{const root=path.join(d,'input');await mkdir(root);const report={credits:[],warnings:[]};for(const ext of ['json','html']){const prefix=path.join(d,`existing-${ext}`),original=prefix+'.'+ext;await writeFile(original,'original bytes');await assert.rejects(writeReports(prefix,report,[root]));assert.equal(await readFile(original,'utf8'),'original bytes');await assert.rejects(readFile(prefix+(ext==='json'?'.html':'.json')),e=>e.code==='ENOENT')}const manifest=path.join(d,'manifest.json');await writeFile(manifest,'manifest bytes');await assert.rejects(writeReports(path.join(d,'manifest'),report,[root]));assert.equal(await readFile(manifest,'utf8'),'manifest bytes')}finally{await rm(d,{recursive:true,force:true})}});
test('report paths within source and export roots are rejected before creation',async()=>{const d=await mkdtemp(path.join(os.tmpdir(),'mosaic-roots-'));try{const src=path.join(d,'src'),out=path.join(d,'export');await mkdir(src);await mkdir(out);for(const root of [src,out]){const prefix=path.join(root,'report');await assert.rejects(writeReports(prefix,{credits:[],warnings:[]},[src,out]),/outside input/);await assert.rejects(readFile(prefix+'.json'),e=>e.code==='ENOENT');await assert.rejects(readFile(prefix+'.html'),e=>e.code==='ENOENT')} }finally{await rm(d,{recursive:true,force:true})}});

test('CLI names both reports and counts their warnings',()=>fixture(async d=>{
  const prefix = path.join(d,'my credits');
  const output = execFileSync(process.execPath,
    ['mosaic.mjs','examples/manifest.json','examples/game','game',prefix,'examples/source'],
    {cwd:new URL('.',import.meta.url),encoding:'utf8'});
  const report = JSON.parse(await readFile(prefix+'.json','utf8'));
  assert.ok(output.includes(prefix+'.json') && output.includes(prefix+'.html'));
  assert.equal(output.split('\n')[1], 'Warnings: missing-expected-hash, unmapped');
  assert.ok(output.includes(report.warnings.length+' warnings'));
  assert.match(await readFile(prefix+'.html','utf8'),/Release credits/);
}));

test('each warning has a matching remedy in JSON and HTML',()=>fixture(async d=>{
  await mkdir(path.join(d,'directory'));
  const outputs = [{path:'page.png',assets:['a']},{path:'absent',assets:['a']}];
  for (const [file,root,hash,expected] of [
    [undefined,d,null,'_path'], ['page.png',undefined,null,'source directory'],
    ['absent',d,null,'Restore'], ['directory',d,null,'regular file'],
    ['page.png',d,null,'SHA-256'], ['page.png',d,'wrong','trusted copy']
  ]) {
    const a = {id:'a',source_path:file,evidence_path:file,sha256:hash,evidence_sha256:hash};
    const report = await inspect({assets:[a],outputs},d,'book',root);
    assert.equal(report.warnings.length,5);
    assert.equal(report.remedies.length,5);
    for (const [i,term] of ['SHA-256','exported file','creator',expected,expected].entries()) {
      assert.ok(report.remedies[i].includes(term));
      assert.ok(html(report).includes(report.warnings[i]+'<br>'+report.remedies[i]));
    }
  }
  const unmapped = await inspect({assets:[],outputs:[]},d,'game',d);
  assert.match(unmapped.remedies[0],/asset IDs/);
}));

test('CLI uses singular counts for one file, credit and warning',()=>fixture(async d=>{
  const manifest = JSON.parse(await readFile(new URL('examples/manifest.json',import.meta.url)));
  manifest.outputs[0].assets = ['illustration'];
  const file = path.join(d,'manifest.json');
  await writeFile(file,JSON.stringify(manifest));
  const out = execFileSync(process.execPath,
    ['mosaic.mjs',file,'examples/book','book',path.join(d,'credits'),'examples/source'],
    {cwd:new URL('.',import.meta.url),encoding:'utf8'});
  assert.equal(out.trim().split('\n').at(-1),'1 file, 1 credited asset, 1 warning');
}));

test('HTML groups shared evidence by path and status without changing JSON',()=>fixture(async d=>{
  const shared = {evidence_path:'a&b.txt',evidence_sha256:'wrong'};
  await writeFile(path.join(d,shared.evidence_path),'changed');
  const assets = [asset('base',shared),asset('<edit>',{...shared,derived_from:['base']}),
    asset('unpinned',{evidence_path:shared.evidence_path}),asset('other',{evidence_path:'page.png',evidence_sha256:'wrong'})];
  const report = await inspect({assets,outputs:[{path:'page.png',assets:['<edit>','unpinned','other']}]},d,'game',d);
  const json = JSON.stringify(report);
  const page = html(report);
  assert.ok(page.includes('evidence hash-mismatch: a&amp;b.txt (affected IDs: &lt;edit&gt;, base)'));
  assert.equal(page.match(/Compare the evidence file/g).length,2);
  assert.ok(page.includes('evidence missing-expected-hash: unpinned'));
  assert.ok(page.includes('evidence hash-mismatch: other'));
  assert.equal(JSON.stringify(report),json);
  assert.equal(report.remedies.filter(r=>r.includes('Compare the evidence file')).length,3);
}));

test('CLI preserves valid UTF-8 credits and rejects malformed manifests before writing', () => fixture(async d => {
  const manifest = JSON.parse(await readFile(new URL('examples/manifest.json', import.meta.url)));
  const hash = createHash('sha256').update(await readFile(new URL('examples/book/art.txt', import.meta.url))).digest('hex');
  const edit = manifest.assets[1];
  edit.creator = 'Example Éditor � 🌙';
  edit.id = ' 裁剪 ';
  manifest.outputs[0].assets = [edit.id];
  manifest.outputs[0].sha256 = hash.toUpperCase();

  const file = path.join(d, 'manifest.json');
  const saved = path.join(d, 'saved');
  const fresh = path.join(d, 'fresh');
  const run = prefix => spawnSync(process.execPath,
    ['mosaic.mjs',file,'examples/book','book',prefix,'examples/source'],
    {cwd:new URL('.', import.meta.url), encoding:'utf8'});
  const valid = Buffer.from(JSON.stringify(manifest));
  await writeFile(file, valid);
  const result = run(saved);
  assert.equal(result.status, 0, result.stderr);
  const json = await readFile(saved+'.json', 'utf8');
  const page = await readFile(saved+'.html', 'utf8');
  const report = JSON.parse(json);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.credits[0], edit);
  assert.ok(page.includes(edit.creator));

  const bom = Buffer.from('\uFEFF');
  const prefixed = path.join(d, 'prefixed');
  await writeFile(file, Buffer.concat([bom, valid]));
  const resultWithBom = run(prefixed);
  assert.equal(resultWithBom.status, 0, resultWithBom.stderr);
  assert.equal(await readFile(prefixed+'.json', 'utf8'), json);
  assert.equal(await readFile(prefixed+'.html', 'utf8'), page);

  const corrupt = Buffer.from(valid);
  corrupt[corrupt.indexOf('Éditor')] = 0xff;
  const blank = structuredClone(manifest);
  blank.assets[1].id = blank.outputs[0].assets[0] = ' \t\u3000';
  for (const [bytes, error] of [
    [corrupt, /UTF-8/],
    [Buffer.from(JSON.stringify(blank)), /asset IDs.*nonblank/i],
    [Buffer.concat([bom, bom, valid]), /JSON/],
    [Buffer.concat([bom, valid.subarray(0, -1)]), /JSON/]
  ]) {
    await writeFile(file, bytes);
    for (const prefix of [fresh, saved]) {
      const failure = run(prefix);
      assert.equal(failure.status, 1);
      assert.match(failure.stderr, error);
      assert.deepEqual(await readFile(file), bytes);
      assert.equal(await readFile(saved+'.json', 'utf8'), json);
      assert.equal(await readFile(saved+'.html', 'utf8'), page);
      for (const ext of ['.json','.html']) await assert.rejects(readFile(fresh+ext), {code:'ENOENT'});
    }
  }
}));

test('manifest errors identify invalid hash and lineage fields before file verification', () => fixture(async d => {
  for (const [fields, error] of [
    [{id:42}, /asset IDs.*nonblank/i],
    [{sha256:0}, /Asset a sha256.*string/],
    [{evidence_sha256:123}, /Asset a evidence_sha256.*string/],
    [{derived_from:'parent'}, /Asset a derived_from.*array/],
    [{derived_from:''}, /Asset a derived_from.*array/],
    [{derived_from:[' ']}, /Referenced asset IDs/]
  ]) {
    await assert.rejects(inspect({assets:[asset('a', fields)], outputs:[]}, d, 'game'), error);
  }
  const output = {path:'absent', assets:['a'], sha256:123};
  await assert.rejects(inspect({assets:[asset('a')], outputs:[output]}, d, 'game'), /Output absent sha256.*string/);
}));
