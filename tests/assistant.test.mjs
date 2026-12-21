import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { OFF_TOPIC_REPLY, detectDate, detectIntent, searchGuide } from '../src/assistant/assistantEngine.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const index = JSON.parse(read('src/assistant/guideIndex.json'));

test('Trợ lý: intents and days are read by rules (no AI)', () => {
  assert.equal(detectIntent('Hôm nay tôi có công tác gì không?'), 'duty');
  assert.equal(detectIntent('hôm nay tôi có việc gì'), 'work');
  assert.equal(detectIntent('thực đơn hôm nay là gì'), 'menu');
  assert.equal(detectIntent('hôm nay ăn gì'), 'menu');
  assert.equal(detectIntent('hôm nay tôi có bị ghi nhận lỗi gì không'), 'fault');
  assert.equal(detectIntent('ngày mai có họp gì không'), 'duty');
  assert.equal(detectIntent('làm sao tạo công việc'), 'help');
  assert.equal(detectIntent('xin chào'), 'greeting');
  assert.equal(detectDate('ngày mai có họp gì', '2026-12-21').date, '2026-12-22');
  assert.equal(detectDate('ngày 25/12 tôi có công tác gì', '2026-12-21').date, '2026-12-25');
  assert.equal(detectDate('hôm nay', '2026-12-21').date, '2026-12-21');
});

test('Trợ lý: how-to questions find the guide topic; off-topic chat gets the fixed reply', () => {
  assert.equal(searchGuide('làm sao tạo công việc', index)[0].id, 'cv-tao-cong-viec');
  assert.equal(searchGuide('đổi mật khẩu ở đâu', index)[0].id, 'doi-mat-khau');
  assert.equal(searchGuide('làm sao chia sẻ văn bản', index)[0].id, 'vb-so-van-ban');
  assert.ok(searchGuide('làm sao gửi duyệt công việc', index).some((t) => t.id === 'cv-van-thu-gui-duyet'));
  for (const q of ['bạn có thích bóng đá không', 'hôm nay trời đẹp quá', 'kể chuyện cười đi']) assert.deepEqual(searchGuide(q, index), [], q);
  assert.equal(OFF_TOPIC_REPLY, 'Xin lỗi bạn, tôi chỉ có thể trả lời các câu hỏi trong hệ thống Lê Văn Tám DMS');
  assert.ok(!index.some((t) => /^(lh-|cn-|dd-)/.test(t.id)), 'hidden Lớp học / Điểm danh topics are not offered');
  // The person's own data only, approved công tác only.
  const server = read('convex/assistant.ts');
  assert.match(server, /loadPublicDutiesOverlapping/);
  assert.match(server, /withIndex\("by_target", \(q\) => q\.eq\("targetUserId", me\)/);
  assert.doesNotMatch(read('src/assistant/AssistantWidget.jsx'), /anyApi\.ai\b|runClaude/, 'never calls AI');
});
