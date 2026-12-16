// Who a model run belongs to (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4b). A run is either an activity of a change request — every run the
// pipeline makes — or another feature's record: change request intake's intake,
// and whatever feature runs a model next. Sessions, traces and the contract
// engine take an owner, so a feature runs a model the way the pipeline does,
// recorded and priced the same way.
//
// The platform never names a feature: `feature` is a label the owning feature
// writes and reads back (`'cr-intake'`), and `id` is its record's id.

export interface ActivityRunOwner {
  kind: 'activity';
  activityRecordId: string;
  changeRequestId: string;
}

export interface FeatureRunOwner {
  kind: 'feature';
  // At most 40 characters: the column that keeps it is VarChar(40).
  feature: string;
  id: string;
  customerId: string;
}

export type RunOwner = ActivityRunOwner | FeatureRunOwner;

export function activityOwner(activityRecordId: string, changeRequestId: string): ActivityRunOwner {
  return { kind: 'activity', activityRecordId, changeRequestId };
}

export function featureOwner(feature: string, id: string, customerId: string): FeatureRunOwner {
  return { kind: 'feature', feature, id, customerId };
}

export function isFeatureOwner(owner: RunOwner): owner is FeatureRunOwner {
  return owner.kind === 'feature';
}
