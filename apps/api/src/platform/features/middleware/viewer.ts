import type { Response } from 'express';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

export function setViewer(res: Response, viewer: Viewer): void {
  res.locals['viewer'] = viewer;
}

export function viewerOf(res: Response): Viewer {
  const viewer: unknown = res.locals['viewer'];
  if (!(viewer instanceof Viewer))
    throw new HttpError(403, 'FORBIDDEN', 'You don’t have permission to do that here.');
  return viewer;
}
