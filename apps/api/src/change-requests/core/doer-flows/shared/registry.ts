import { doerReviewAndDo } from '../doer-review-and-do/flow.js';
import { doerReviewer } from '../doer-reviewer/flow.js';
import type { DoerFlow, FlowSelection } from './flow.js';

const flows = new Map<string, DoerFlow>([
  [doerReviewer.name, doerReviewer],
  [doerReviewAndDo.name, doerReviewAndDo],
]);

export function doerFlowOf(selection?: FlowSelection): DoerFlow {
  if (selection === undefined) return doerReviewer;
  const flow = flows.get(selection.name);
  if (!flow) throw new Error(`Unsupported doer flow: ${selection.name}`);
  return flow;
}
