import test from 'node:test';
import assert from 'node:assert/strict';
import { canEditCampaign, canReviewCampaign, canSubmitCampaign } from '../src/campaigns/policy.js';

test('campaign submission requires draft and confirmed channel authorization', () => {
  assert.equal(canSubmitCampaign('draft','bot_admin','2026-12-12T00:00:00Z'), true);
  assert.equal(canSubmitCampaign('draft','partner_authorized','2026-12-12T00:00:00Z'), true);
  assert.equal(canSubmitCampaign('draft','unknown',null), false);
  assert.equal(canSubmitCampaign('draft','not_authorized',null), false);
  assert.equal(canSubmitCampaign('approved','bot_admin','2026-12-12T00:00:00Z'), false);
});

test('only a different owner/admin may review a pending campaign', () => {
  assert.equal(canReviewCampaign('admin','creator','reviewer','pending_approval'), true);
  assert.equal(canReviewCampaign('owner','creator','reviewer','pending_approval'), true);
  assert.equal(canReviewCampaign('operator','creator','reviewer','pending_approval'), false);
  assert.equal(canReviewCampaign('admin','creator','creator','pending_approval'), false);
  assert.equal(canReviewCampaign('admin','creator','reviewer','draft'), false);
});

test('only creators or admins can edit draft and rejected campaigns', () => {
  assert.equal(canEditCampaign('operator','creator','creator','draft'), true);
  assert.equal(canEditCampaign('operator','creator','other','draft'), false);
  assert.equal(canEditCampaign('admin','creator','reviewer','rejected'), true);
  assert.equal(canEditCampaign('operator','creator','creator','approved'), false);
});
