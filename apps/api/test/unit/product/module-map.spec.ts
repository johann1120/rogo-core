import { describe, expect, it } from 'vitest';
import {
  directPlacementFor,
  moduleForProject,
  placementFor,
} from '../../../src/product/core/tickets/module-map.js';

const pipeline = {
  itemId: '1',
  name: 'Pipeline',
  description: '',
  used: true,
  builtByRogo: true,
  ownerId: '9',
  projectId: 'p',
  repositoryId: 'r',
  productItemId: '31',
  parentItemId: '2',
};
const items = [
  { id: '3', moduleItemIds: ['1'] },
  { id: '4', moduleItemIds: ['5'] },
  { id: '6', moduleItemIds: ['1'], parentId: '3' },
];

const board = { modules: [pipeline], openDevItems: items, newWorkGroupId: 'new' };
describe('module placements', () => {
  it('uses the named parent or creates top-level work', () => {
    expect(placementFor(board, 'Pipeline', '3')).toMatchObject({
      module: pipeline,
      destination: { parentItemId: '3' },
      ownerId: '9',
    });
    expect(placementFor(board, 'Pipeline')?.destination).toEqual({
      parentItemId: null,
      groupId: 'new',
    });
    expect(placementFor(board, 'Pipeline', '6')?.destination).toEqual({
      parentItemId: null,
      groupId: 'new',
    });
    expect(directPlacementFor(board, pipeline)?.destination).toEqual({ parentItemId: '2' });
    expect(directPlacementFor(board, { ...pipeline, parentItemId: null })?.destination).toEqual({
      parentItemId: null,
      groupId: 'new',
    });
  });
  it('refuses an unknown module or a parent outside the open items of that module', () => {
    expect(() => placementFor(board, 'Other')).toThrow('known module');
    for (const id of ['4', '7'])
      expect(() => placementFor(board, 'Pipeline', id)).toThrow('open item');
  });
  it('has no place in an unused module', () => {
    expect(
      placementFor({ ...board, modules: [{ ...pipeline, used: false }] }, 'Pipeline'),
    ).toBeNull();
  });
  it('direct work requires a unique active Rogo module', () => {
    expect(moduleForProject([pipeline], 'p')).toEqual(pipeline);
    const unmapped = { ...pipeline, parentItemId: null };
    expect(moduleForProject([unmapped], 'p')).toEqual(unmapped);
    expect(moduleForProject([pipeline, pipeline], 'p')).toBeNull();
    expect(moduleForProject([{ ...pipeline, builtByRogo: false }], 'p')).toBeNull();
    expect(moduleForProject([{ ...pipeline, used: false }], 'p')).toBeNull();
  });
});
