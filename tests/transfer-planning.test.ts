import { expect, it } from 'vitest';
import { compareAccountIds } from '../src/domain/transfer.js';

it('orders account IDs numerically across digit widths and beyond the safe Number range', () => {
  expect(['10', '9007199254740993', '2', '9007199254740992'].sort(compareAccountIds))
    .toEqual(['2', '10', '9007199254740992', '9007199254740993']);
});
