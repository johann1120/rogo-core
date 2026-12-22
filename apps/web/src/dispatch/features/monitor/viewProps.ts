import type { InFlightView } from '@rogo/api-schemas';
import type { MonitorItem } from './monitorModel';

/** What every monitor view is handed. */
export interface MonitorViewProps {
  readonly items: readonly MonitorItem[];
  readonly view: Pick<InFlightView, 'workItems' | 'repositories' | 'projects'>;
  readonly nowMs: number;
  readonly selectedId: string | null;
  readonly onSelect: (item: MonitorItem) => void;
}
