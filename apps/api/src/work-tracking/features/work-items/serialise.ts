// The wire serializer is shared with the published WorkItemReader.detail port.
export {
  createdByWire,
  type SystemNames,
  serialiseChangeRequestsView,
  serialiseOrderView,
  serialiseWorkItem,
  serialiseWorkItemRef,
  systemNamesOf,
  wireWorkItem,
} from '../../core/work-items/serialise.js';
