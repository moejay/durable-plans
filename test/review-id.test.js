import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewId } from '../review-id.js';

const id = '12345678-1234-1234-1234-123456789abc';

test('review references accept IDs, paths and links without query or fragment metadata', () => {
  for (const ref of [` ${id} `, `/r/${id}/`, `https://example.org/r/${id}?view=1#section`]) {
    assert.equal(reviewId(ref), id);
  }
});

test('unrelated URLs and incomplete references do not identify a review', () => {
  for (const ref of [null, id.slice(1), `/r/${id}/extra`, `https://example.org/?id=${id}`]) {
    assert.equal(reviewId(ref), null);
  }
});
