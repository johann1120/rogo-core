import type { ToolCall } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { Viewer } from '../../src/shared/core/domain/access-scope.js';

export const SEES_ALL: ToolCall = { viewer: Viewer.system(null) };

export const EVERYONE = Viewer.system(null);
