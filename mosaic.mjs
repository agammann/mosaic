#!/usr/bin/env node
import {isUtf8} from 'node:buffer';
import {createReadStream} from 'node:fs';
import {readFile, readdir, lstat, realpath, open, unlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hasText = value => typeof value === 'string' && value.trim().length > 0;
function validateHash(value, label) {
  if (value != null && typeof value !== 'string') throw Error(`${label} must be a string`);
}
function validatePath(value, label) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('\\') || value.includes(':') || value.split('/').some(x => !x || x === '.' || x === '..')) throw Error(`Invalid ${label} path: ${value}`);
}
class NonRegularFileError extends Error {}

async function hashFile(root, relative) {
  validatePath(relative, 'input');
  let current = path.resolve(root);
  if ((await lstat(current)).isSymbolicLink()) throw Error(`Symlink root not supported: ${current}`);
  let stat;
  for (const component of relative.split('/')) {
    current = path.join(current, component);
    stat = await lstat(current);
    if (stat.isSymbolicLink()) throw Error(`Symlink not supported: ${current}`);
  }
  if (!stat.isFile()) throw new NonRegularFileError(`Expected a regular file: ${relative}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(current)) hash.update(chunk);
  return hash.digest('hex');
}
async function verifyFile(root, filename, expected, hashes) {
  if (!filename) return {status:'missing-path'};
  validatePath(filename,'input');
  if (!root) return {path:filename,status:'missing-root'};
  try {
    if (!hashes.has(filename)) hashes.set(filename, await hashFile(root,filename));
    const sha256 = hashes.get(filename);
    return {path:filename,sha256,status:!expected ? 'missing-expected-hash' : expected.toLowerCase() === sha256 ? 'matched' : 'hash-mismatch'};
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return {path:filename,status:'missing-file'};
    if (e instanceof NonRegularFileError) return {path:filename,status:'not-regular-file'};
    throw e;
  }
}
async function files(root, dir = root) {
  if ((await lstat(dir)).isSymbolicLink()) throw Error(`Symlink not supported: ${dir}`);
  const result = [];
  for (const entry of await readdir(dir, {withFileTypes:true})) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw Error(`Symlink not supported: ${full}`);
    if (entry.isDirectory()) result.push(...await files(root, full));
    else if (entry.isFile()) result.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return result.sort();
}
function remedy(status, kind) {
  const hash = kind === 'evidence' ? 'evidence_sha256' : 'sha256';
  switch (status) {
    case 'unmapped': return 'Add this export path and its asset IDs to outputs or remove the unintended file from the export.';
    case 'missing output': return 'Restore the exported file or correct its path in outputs.';
    case 'incomplete evidence': return 'Fill in creator, source_url, license and evidence from verified records.';
    case 'missing-path': return `Set ${kind}_path relative to the source directory.`;
    case 'missing-root': return 'Supply the source directory containing the declared files.';
    case 'missing-file': return `Restore the file or correct ${kind}_path in the manifest.`;
    case 'not-regular-file': return `Point ${kind}_path to a regular file instead of a directory.`;
    case 'missing-expected-hash': return `Verify the intended ${kind} file and record its SHA-256 in ${hash} on the ${kind === 'output' ? 'output' : 'asset'} entry.`;
    case 'hash-mismatch': return `Compare the ${kind} file with a trusted copy. Restore it or update ${hash} only after confirming the change.`;
  }
}

export async function inspect(manifest, root, kind, sourceRoot) {
  if (!['game','book'].includes(kind)) throw Error('Adapter must be game or book');
  if (!Array.isArray(manifest?.assets) || !Array.isArray(manifest.outputs)) throw Error('Manifest needs assets and outputs arrays');
  const assets = new Map();
  for (const a of manifest.assets) {
    if (!hasText(a?.id)) throw Error('Asset IDs must be nonblank strings');
    if (assets.has(a.id)) throw Error(`Duplicate asset ID: ${a.id}`);
    validateHash(a.sha256, `Asset ${a.id} sha256`);
    validateHash(a.evidence_sha256, `Asset ${a.id} evidence_sha256`);
    if (a.derived_from !== undefined && !Array.isArray(a.derived_from)) {
      throw Error(`Asset ${a.id} derived_from must be an array of asset IDs`);
    }
    assets.set(a.id,a);
  }
  const lineages = new Map(), visiting = new Set();
  function lineage(id) {
    if (!hasText(id)) throw Error('Referenced asset IDs must be nonblank strings');
    const cached = lineages.get(id);
    if (cached) return cached;
    const a = assets.get(id);
    if (!a) throw Error(`Unknown asset: ${id}`);
    if (visiting.has(id)) throw Error(`Derivative cycle: ${[...visiting,id].join(' -> ')}`);
    visiting.add(id);
    const ids = collectLineages(a.derived_from, new Set([id]));
    visiting.delete(id);
    lineages.set(id, ids);
    return ids;
  }
  function collectLineages(roots, ids = new Set()) {
    if (roots) roots.forEach(root => {
      for (const id of lineage(root)) ids.add(id);
    });
    return ids;
  }
  for (const id of assets.keys()) lineage(id);
  const shipped = await files(root), mapping = new Map();
  for (const o of manifest.outputs) {
    validatePath(o?.path,'output');
    validateHash(o.sha256, `Output ${o.path} sha256`);
    if (mapping.has(o.path)) throw Error(`Duplicate output: ${o.path}`);
    if (!Array.isArray(o.assets) || !o.assets.length) throw Error(`Output needs assets: ${o.path}`);
    o.assets.forEach(lineage);
    mapping.set(o.path,o);
  }
  const credits = new Map(), outputs = [];
  for (const filename of shipped) {
    const sha256 = await hashFile(root,filename);
    const declared = mapping.get(filename);
    const ids = declared ? [...collectLineages(declared.assets)] : [];
    for (const id of ids) credits.set(id, assets.get(id));
    outputs.push({path:filename,sha256,page:kind === 'book' ? (declared?.page ?? null) : undefined,assets:ids, status:declared ? (!declared.sha256 ? 'missing-expected-hash' : declared.sha256.toLowerCase() !== sha256 ? 'hash-mismatch' : 'mapped') : 'unmapped'});
  }
  const warnings = [], remedies = [];
  function warn(status, name, kind) {
    warnings.push(`${kind && kind !== 'output' ? kind+' ' : ''}${status}: ${name}`);
    remedies.push(remedy(status, kind));
  }
  for (const o of outputs) if(o.status !== 'mapped') warn(o.status, o.path, 'output');
  for (const o of manifest.outputs) if (!shipped.includes(o.path)) warn('missing output', o.path);
  const verification = [];
  // Reuse file reads within this inspection, but check every declaration independently.
  const hashes = new Map();
  for (const a of credits.values()) {
    if (![a.creator, a.source_url, a.license, a.evidence].every(hasText)) warn('incomplete evidence', a.id);
    const source = await verifyFile(sourceRoot,a.source_path,a.sha256,hashes);
    const evidence = await verifyFile(sourceRoot,a.evidence_path,a.evidence_sha256,hashes);
    verification.push({asset:a.id,source,evidence});
    if (source.status !== 'matched') warn(source.status, a.id, 'source');
    if (evidence.status !== 'matched') warn(evidence.status, a.id, 'evidence');
  }
  return {schema:'mosaic-report-2',adapter:kind,outputs,credits:[...credits.values()],verification,warnings,remedies};
}
export function html(report) {
  const display = (value, fallback) => esc(hasText(value) ? value : fallback);
  const credits = report.credits.map(a=>`<li><strong>${display(a.title, a.id)}</strong> — ${display(a.creator, 'Creator unknown')}<br>License: ${display(a.license, 'unknown')} · Source: ${display(a.source_url, 'unknown')}<br>Evidence: ${display(a.evidence, 'missing')}</li>`).join('\n');
  const groups = new Map(), byWarning = new Map();
  for (const {asset,evidence} of report.verification ?? []) {
    if (!evidence.path || evidence.status === 'matched') continue;
    const prefix = `evidence ${evidence.status}: `;
    const label = prefix + evidence.path;
    if (!groups.has(label)) groups.set(label,{label,ids:[]});
    const group = groups.get(label);
    group.ids.push(asset);
    byWarning.set(prefix + asset,group);
  }
  const warnings = report.warnings.map((w,i)=>{
    const group = byWarning.get(w);
    if (group && group.ids.length > 1) {
      if (group.shown) return '';
      group.shown = true;
      w = `${group.label} (affected IDs: ${group.ids.join(', ')})`;
    }
    const suggestion = report.remedies?.[i];
    return `<li>${esc(w)}${suggestion ? '<br>'+esc(suggestion) : ''}</li>`;
  }).join('\n');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Release credits</title><style>body{font:16px/1.6 system-ui;max-width:48rem;margin:3rem auto;padding:0 1rem}li{margin:1rem 0}@media print{body{margin:0}}</style><h1>Release credits</h1><p>Based on declarations and files scanned. Review before publication.</p><ul>${credits}</ul><h2>Needs review</h2><ul>${warnings || '<li>None detected; declarations still require review.</li>'}</ul></html>`;
}
function inside(root, candidate) {
  const relative = path.relative(root,candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
// Reserve both output names before writing either one. Existing files, including
// inputs and prior reports, are never opened for writing.
export async function writeReports(prefix, report, protectedRoots) {
  const names = [`${prefix}.json`,`${prefix}.html`];
  const roots = await Promise.all(protectedRoots.map(root => realpath(root)));
  const targets = [];
  for (const name of names) {
    const absolute = path.resolve(name);
    const parent = await realpath(path.dirname(absolute));
    const target = path.join(parent,path.basename(absolute));
    if (roots.some(root => inside(root,target))) throw Error(`Report output must be outside input directories: ${name}`);
    targets.push(target);
  }
  const opened = [];
  try {
    for (const target of targets) {
      const handle = await open(target,'wx');
      opened.push({target,handle,stat:await handle.stat()});
    }
    await opened[0].handle.writeFile(JSON.stringify(report,null,2)+'\n');
    await opened[1].handle.writeFile(html(report));
  } catch (error) {
    for (const item of opened) {
      try { await item.handle.close(); item.closed = true; }
      catch (closeError) { error.message += `; close failed for ${item.target}: ${closeError.message}`; }
      try {
        const current = await lstat(item.target);
        if (current.dev === item.stat.dev && current.ino === item.stat.ino) await unlink(item.target);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') error.message += `; cleanup failed for ${item.target}: ${cleanupError.message}`;
      }
    }
    throw error;
  } finally {
    await Promise.all(opened.filter(item => !item.closed).map(item => item.handle.close()));
  }
  return names;
}
async function main() {
  const [manifestFile,root,kind,out,sourceRoot] = process.argv.slice(2);
  if (!out || !sourceRoot) throw Error('Usage: node mosaic.mjs manifest.json export-directory game|book report-prefix source-directory');
  const bytes = await readFile(manifestFile);
  if (!isUtf8(bytes)) throw Error('Invalid UTF-8 in manifest. Save the manifest as UTF-8 and retry.');
  const manifest = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  const report = await inspect(manifest,root,kind,sourceRoot);
  const names = await writeReports(out,report,[root,sourceRoot]);
  console.log(`Wrote ${names.join(" and ")}`);
  const warningNames = new Set(report.warnings.map(w => w.split(':', 1)[0]));
  if (warningNames.size) console.log('Warnings: ' + [...warningNames].join(', '));
  const count = (items, label) => `${items.length} ${label}${items.length === 1 ? '' : 's'}`;
  console.log([count(report.outputs,'file'), count(report.credits,'credited asset'), count(report.warnings,'warning')].join(', '));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e=>{console.error(e.message);process.exitCode=1});
