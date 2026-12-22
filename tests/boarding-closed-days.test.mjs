import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { cleanClosedReason, closedReasonOn } from '../convex/boardingPolicy.ts';
import { parseMenuWorkbook } from '../src/boarding/boardingMonthExcel.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('nghỉ bán trú: marked days and weekends without a menu', () => {
  assert.equal(closedReasonOn('2026-12-22', { closed: 'Nghỉ thi học kì 1', normal: 'Cơm' }), 'Nghỉ thi học kì 1');
  assert.equal(closedReasonOn('2026-12-29', { normal: 'Cơm' }), '');
  assert.equal(closedReasonOn('2026-12-29', null), '', 'a weekday without a menu is still a normal day');
  assert.equal(closedReasonOn('2026-12-26', null), 'Cuối tuần');
  assert.equal(closedReasonOn('2026-12-26', { normal: 'Cơm' }), '', 'a Saturday the kitchen cooks');
  assert.equal(cleanClosedReason('  '), undefined);
});

test('a nghỉ day has 0 portions, no điểm danh, and nobody is reported as not having taken it', () => {
  const meals = read('convex/boardingMeals.ts');
  assert.match(meals, /else if \(!closed\) \{\s*totals\.total \+= 1;/);
  assert.match(meals, /const eating = closed \? \[\] :/);
  assert.match(meals, /notTaken: closed \? \[\] :/);
  assert.match(meals, /throw new ConvexError\(BOARDING_DAY_CLOSED\)/);
  const setClosed = meals.slice(meals.indexOf('export const setClosedDays'), meals.indexOf('export const copyMenuWeek'));
  assert.match(setClosed, /assertManager\(actor\)/);
  assert.doesNotMatch(setClosed, /normal:|dessert:/, 'dishes already entered stay');
});

test('Excel: "Nghỉ …" in the first dish column marks the day', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([['Ngày', 'Bình thường', 'a', 'b', 'c'], ['22/12/2026', 'Nghỉ thi học kì 1', '', '', ''], ['24/12/2026', 'Nghỉ: Lễ', '', '', ''], ['29/12/2026', 'Gà om sả nghệ', '', '', 'Bánh']]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'x');
  const { rows, errors } = await parseMenuWorkbook(new Blob([XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })]));
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map((row) => [row.date, row.closed || '', row.normal]), [['2026-12-22', 'Nghỉ thi học kì 1', ''], ['2026-12-24', 'Lễ', ''], ['2026-12-29', '', 'Gà om sả nghệ']]);
});
