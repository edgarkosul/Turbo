// core/groups.test.mjs — покрытие карты групп по всему корпусу.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractFailedAudits } from './normalize.mjs';
import { groupFor, GROUPS } from './groups.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const files = readdirSync(FIX).filter((f) => f.endsWith('.json'));

test('каждая группа имеет имя и валидный effort', () => {
  for (const [id, g] of Object.entries(GROUPS)) {
    assert.ok(g.name && g.name.length > 0, `${id}: нет имени`);
    assert.ok(['low', 'medium', 'high'].includes(g.effort), `${id}: effort=${g.effort}`);
  }
});

test('доля непопавших в группу провальных аудитов < 10% (план 1.3)', () => {
  const seen = new Map(); // audit_id → сколько раз встретился провальным
  for (const f of files) {
    const fs = extractFailedAudits(JSON.parse(readFileSync(join(FIX, f), 'utf8')));
    for (const p of fs.problems) seen.set(p.id, (seen.get(p.id) ?? 0) + 1);
  }
  const uniqueIds = [...seen.keys()];
  const unmapped = uniqueIds.filter((id) => groupFor(id).id === 'other');
  const share = unmapped.length / Math.max(uniqueIds.length, 1);

  assert.ok(
    share < 0.1,
    `«прочее» = ${(share * 100).toFixed(0)}% (${unmapped.length}/${uniqueIds.length}). ` +
    `Не замаплены: ${unmapped.join(', ')}`,
  );
});

test('известный аудит группируется человеко-читаемо', () => {
  assert.equal(groupFor('render-blocking-insight').id, 'render-blocking');
  assert.equal(groupFor('image-delivery-insight').id, 'images');
  assert.ok(groupFor('image-delivery-insight').name.length > 0);
  assert.equal(groupFor('нет-такого-аудита').id, 'other');
});
