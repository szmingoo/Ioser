import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outfile = path.join('.test-data', 'crud-exploration.mjs');
fs.mkdirSync('.test-data', { recursive: true });
await build({ entryPoints: ['src/main/exploration.ts'], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { crudStepOfLabel, crudStepsOfSnapshot } = await import(pathToFileURL(path.resolve(outfile)).href);

test('CRUD labels are recognised from iOS accessibility text', () => {
  assert.equal(crudStepOfLabel('新建'), 'create');
  assert.equal(crudStepOfLabel('新增计划'), 'create');
  assert.equal(crudStepOfLabel('Add item'), 'create');
  assert.equal(crudStepOfLabel('保存'), 'save');
  assert.equal(crudStepOfLabel('submit form'), 'save');
  assert.equal(crudStepOfLabel('编辑'), 'edit');
  assert.equal(crudStepOfLabel('delete'), 'delete');
  assert.equal(crudStepOfLabel('移除'), 'delete');
  assert.equal(crudStepOfLabel('查看'), undefined);
  assert.equal(crudStepOfLabel('delete all'), undefined);
  assert.equal(crudStepOfLabel(''), undefined);
});

test('CRUD steps are collected only from enabled clickable controls', () => {
  const node = (description, clickable = true, enabled = true) => ({ id: 1, text: '', description, resource: '', kind: 'Button', box: [0, 0, 10, 10], clickable, enabled });
  const snapshot = { nodes: [node('新建'), node('保存'), node('编辑', false), node('删除', true, false), node('其他')], scrollAreas: [] };
  assert.deepEqual(crudStepsOfSnapshot(snapshot), ['create', 'save']);
});
