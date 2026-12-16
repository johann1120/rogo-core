// Where the Dashboard's two reads meet: the names the Dispatcher's words need, from the in-flight
// view and the code maps (a functional area's name and path, a repository, a work item's number,
// what a queued one waits on, how each piece touches a functional area); and the filters
// narrowing its findings as they narrow the column — State ignored, a change request on the line
// matched as its row is, a piece off the line (a work item waiting for intake, a draft the view
// does not hold) by what the view knows of it, and a finding shown when any piece it names passes.

import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW, type FlightFilters } from '@/dispatch/lib/flightFilters';
import { B30, REFS } from './__fixtures__/dispatchReport';
import {
  CR,
  inFlightView,
  PROJECT_ADMIN,
  PROJECT_MVP,
  REPO_ADMIN,
  REPO_MVP,
  TREES,
  WI,
} from './__fixtures__/inFlightView';
import { dispatchLookups, dispatchVisible } from './dispatchModel';

const view = inFlightView();

function visible(filters: Partial<FlightFilters>, wantedAreas: ReadonlySet<string> | null = null) {
  return dispatchVisible(view, { ...DEFAULT_VIEW, ...filters }, wantedAreas);
}

describe('dispatchLookups', () => {
  const lookups = dispatchLookups(view, TREES);

  it('names functional areas, with their path, repositories and work items', () => {
    expect(lookups.functionalAreaName(REPO_MVP, 'workflow')).toBe('Workflow');
    expect(lookups.functionalAreaName(REPO_MVP, 'gone')).toBe('gone');
    expect(lookups.functionalAreaPath?.(REPO_MVP, 'workflow')).toBe('Orchestration › Workflow');
    expect(lookups.functionalAreaPath?.(REPO_ADMIN, 'nowhere')).toBe('nowhere');
    expect(lookups.repositoryName(REPO_ADMIN)).toBe('rogo-admin');
    expect(lookups.repositoryName(WI.E7)).toBeNull();
    expect(lookups.workItemNumber?.(WI.E7)).toBe('E-7');
  });

  it('says what a queued change request waits on', () => {
    expect(lookups.waitsOn?.(CR[42])).toEqual(['CR-41']);
    expect(lookups.waitsOn?.(CR[41])).toEqual([]);
  });

  it('says how each piece touches a functional area', () => {
    expect(lookups.touchOf?.(REFS[41], REPO_MVP, 'workflow')).toEqual({
      how: 'changed',
      files: 4,
      undeclared: false,
    });
    expect(lookups.touchOf?.(REFS[43], REPO_MVP, 'workflow')).toEqual({ how: 'declared' });
    expect(lookups.touchOf?.(REFS[43], REPO_ADMIN, 'workflow')).toBeNull();
    const e19 = { ...B30, id: WI.E19, workItemKind: 'epic' as const };
    expect(lookups.touchOf?.(e19, REPO_MVP, 'observability')).toEqual({ how: 'targets' });
    expect(lookups.touchOf?.(e19, REPO_MVP, 'deploy')).toBeNull();
  });
});

describe('dispatchVisible', () => {
  it('shows everything without a filter, and ignores State as the column does', () => {
    expect(visible({})([REFS[41]])).toBe(true);
    expect(visible({})([B30])).toBe(true);
    expect(visible({ states: ['done'] })([REFS[43]])).toBe(true);
  });

  it('matches a change request on the line as its row, and a finding when any piece passes', () => {
    const search = visible({ q: 'CR-41' });
    expect(search([REFS[41]])).toBe(true);
    expect(search([REFS[43]])).toBe(false);
    expect(search([REFS[43], REFS[41]])).toBe(true);
    expect(visible({ kinds: ['bug'] })([REFS[43]])).toBe(true);
    expect(visible({ kinds: ['bug'] })([REFS[41]])).toBe(false);
    expect(visible({ station: 'build' })([REFS[41]])).toBe(true);
  });

  it('matches work off the line by what the view knows of it', () => {
    expect(visible({ kinds: ['bug'] })([B30])).toBe(true);
    expect(visible({ kinds: ['epic'] })([B30])).toBe(false);
    expect(visible({ q: 'retry does' })([B30])).toBe(true);
    // At no station, and targeting nothing the view knows.
    expect(visible({ station: 'build' })([B30])).toBe(false);
    expect(
      visible({ areas: [`${REPO_MVP}:workflow`] }, new Set([`${REPO_MVP}:workflow`]))([B30]),
    ).toBe(false);
    // A draft the view does not hold: its repository's project, its work item's kind and title.
    expect(visible({ projects: [PROJECT_MVP] })([REFS[52]])).toBe(true);
    expect(visible({ projects: [PROJECT_ADMIN] })([REFS[52]])).toBe(false);
    expect(visible({ kinds: ['bug'] })([REFS[52]])).toBe(true);
    expect(visible({ q: 'facts are lost' })([REFS[52]])).toBe(true);
  });
});
