import fs from 'node:fs';
import process from 'node:process';

const file = 'opencode-web-minimap.user.js';
const source = fs.readFileSync(file, 'utf8');
const errors = [];
const warnings = [];

const fail = (message) => errors.push(message);

const blockMatch = source.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
if (!blockMatch) {
  fail('не найден блок // ==UserScript== ... // ==/UserScript==');
} else {
  const meta = new Map();
  for (const line of blockMatch[1].split(/\r?\n/)) {
    const match = line.match(/^\s*\/\/\s*@([^\s]+)\s*(.*?)\s*$/);
    if (!match) continue;
    const key = match[1];
    const value = match[2];
    if (!meta.has(key)) meta.set(key, []);
    meta.get(key).push(value);
  }

  const required = ['name', 'namespace', 'version', 'match', 'grant', 'run-at'];
  for (const key of required) {
    if (!meta.has(key) || meta.get(key).some((value) => !value)) {
      fail(`обязательное поле @${key} отсутствует или пустое`);
    }
  }

  const versions = meta.get('version') || [];
  if (versions.length > 1) fail(`дублируется @version: ${versions.join(', ')}`);

  const version = versions[0] || '';
  if (version && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    fail(`@version не semver: ${version}`);
  }

  const runAt = meta.get('run-at')?.[0] || '';
  if (runAt && runAt !== 'document-start') {
    fail(`@run-at должен быть document-start, сейчас: ${runAt}`);
  }

  const downloadUrl = meta.get('downloadURL')?.[0] || '';
  const updateUrl = meta.get('updateURL')?.[0] || '';
  if (downloadUrl && updateUrl && downloadUrl !== updateUrl) {
    warnings.push('@downloadURL и @updateURL отличаются');
  }
  if (!downloadUrl || !updateUrl) {
    warnings.push('@downloadURL/@updateURL не заданы: обновление зависит от менеджера');
  }

  const scriptVersionMatches = [...source.matchAll(/const\s+SCRIPT_VERSION\s*=\s*['"]([^'"]+)['"]/g)];
  if (scriptVersionMatches.length !== 1) {
    fail(`SCRIPT_VERSION должен быть объявлен один раз, найдено: ${scriptVersionMatches.length}`);
  } else if (version && scriptVersionMatches[0][1] !== version) {
    fail(`SCRIPT_VERSION (${scriptVersionMatches[0][1]}) не совпадает с @version (${version})`);
  }

  const tag = process.env.GITHUB_REF_NAME || '';
  if (/^v\d+\.\d+\.\d+$/.test(tag)) {
    const tagVersion = tag.slice(1);
    if (version !== tagVersion) {
      fail(`тег ${tag} не совпадает с @version ${version}`);
    }
  }
}

for (const warning of warnings) console.warn(`warning: ${warning}`);
for (const error of errors) console.error(`error: ${error}`);

if (errors.length > 0) {
  process.exitCode = 1;
} else {
  console.log('userscript metadata: ok');
}
