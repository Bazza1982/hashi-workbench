import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANNOUNCEMENT_POLL_INTERVAL_MS,
  announcementBoardUrl,
} from './useAnnouncementBoard.js';
import { composeOperationalFooterMessages } from '../workbench-shell/operationalWarningText.js';
import { DEFAULT_ANNOUNCEMENTS } from '../../../shared/announcement_contract.js';

test('announcement board polls every 60 seconds and propagates active language', () => {
  assert.equal(ANNOUNCEMENT_POLL_INTERVAL_MS, 60_000);
  assert.equal(announcementBoardUrl(''), '/api/announcements');
  assert.equal(announcementBoardUrl(null), '/api/announcements');
  assert.equal(announcementBoardUrl('zh-CN'), '/api/announcements?lang=zh-CN');
  assert.equal(announcementBoardUrl(' en '), '/api/announcements?lang=en');
});

test('OperationalFooter messages keep custom Hub announcements without appending default taglines', () => {
  const custom = [
    '本次会话已运行 0 小时 42 分钟 · 剩余余额 9 小时 18 分钟',
    '欲知私有部署详情，请垂询『客户服务智能体』。',
  ];
  const result = composeOperationalFooterMessages({
    warnings: [],
    announcements: custom,
    enabled: true,
  });
  assert.deepEqual(result, custom);
  for (const fallback of DEFAULT_ANNOUNCEMENTS) {
    assert.equal(result.includes(fallback), false);
  }
});
