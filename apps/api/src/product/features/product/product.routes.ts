import { type Router as ExpressRouter, Router } from 'express';
import { areasRouter } from './areas.routes.js';
import { subjectAttachmentsRouter } from './attachments.routes.js';
import { captureRouter } from './capture.routes.js';
import { descriptionsRouter } from './descriptions.routes.js';
import { ideasRouter } from './ideas.routes.js';
import { notesRouter } from './notes.routes.js';
import { projectsRouter } from './projects.routes.js';
import { productReadRouter } from './read.routes.js';
import { productWorkRouter } from './work.routes.js';

export const productRouter: ExpressRouter = Router();

productRouter.use(descriptionsRouter);
productRouter.use(notesRouter);

productRouter.use(areasRouter);
productRouter.use(ideasRouter);

productRouter.use(projectsRouter);

productRouter.use(subjectAttachmentsRouter);

productRouter.use(productReadRouter);

productRouter.use(productWorkRouter);

productRouter.use(captureRouter);
