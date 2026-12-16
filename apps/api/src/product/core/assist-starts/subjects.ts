import { nativeSubjectKindSchema } from '@rogo/api-schemas';
import type { AskStartKind } from '../../../agent-execution/core/assist/starts.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { currentPlaces } from '../../../shared/core/domain/access-scope.js';
import { customerOfProductSubject } from '../subject-customers.js';
import { getSubjectService } from '../subjects/SubjectService.js';

export function productAskStarts(): AskStartKind[] {
  return nativeSubjectKindSchema.options.map((kind) => ({
    kind,
    hasSubject: true,
    subjectArg: `${kind}Id`,
    type: kind,
    read: 'work.view',
    customerOf: (start) =>
      start.subjectId === undefined
        ? Promise.resolve(null)
        : customerOfProductSubject(kind, start.subjectId),
    subjectOf: async (id) => {
      if (id === undefined) return null;
      const customerId = await customerOfProductSubject(kind, id);
      if (customerId === null) return null;
      const subject = await getSubjectService().resolve(customerId, kind, id);
      return {
        name: subject.name,
        title: `Ask about ${subject.name}`,
        promptLines: `You help the person shape this ${kind}: "${subject.name}" (${kind}Id ${id}, customerId ${customerId}). Read its document, notes, files and delivery through subject_read before making a change. Reversible edits apply with Undo; acts that cost something ask first. Cite the notes used in a description edit as sourceNoteIds.`,
        codeLine:
          'These read-only checkouts are the subject’s project repositories at their default branch.',
        intro: `Read this ${kind} with subject_read, then wait for the person.`,
        ref: { [`${kind}Id`]: id },
      };
    },
    codeOf: async (id, customerId) => {
      if (id === undefined || (await customerOfProductSubject(kind, id)) !== customerId) return [];
      const subject = await getSubjectService().resolve(customerId, kind, id);
      const products = await getOrgDirectory().products(customerId, currentPlaces());
      const projects =
        subject.projectId === null
          ? products
              .filter((product) => product.id === subject.productId)
              .flatMap((product) => product.projects)
              .map((project) => project.id)
          : [subject.projectId];
      const repos = await getOrgDirectory().repositories(projects, currentPlaces());
      const needs = [];
      for (const repo of repos)
        if ((await getOrgDirectory().customerOfRepository(repo.id)) === customerId)
          needs.push({ repositoryId: repo.id });
      return needs;
    },
  }));
}
