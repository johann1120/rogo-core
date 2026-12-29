import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { FileSubject } from '../../core/subject-files/file-subjects.js';
import { argsOf, type DestinationArgs, destinationOf, refOf, type SubjectArgs } from './common.js';

interface FileSubjectArgs extends Omit<SubjectArgs, 'subjectKind'> {
  subjectKind: SubjectArgs['subjectKind'] | 'work_item';
  workItemId?: string | undefined;
}

interface FileDestinationArgs extends Omit<DestinationArgs, 'toKind'> {
  toKind: DestinationArgs['toKind'] | 'work_item';
  toWorkItemId?: string | undefined;
}

function workItem(id: string | undefined, name: string): FileSubject {
  if (id === undefined) throw new HttpError(400, 'SUBJECT_REQUIRED', `Name the ${name}.`);
  return { kind: 'work_item', id };
}

export function fileSubjectOf(args: FileSubjectArgs): FileSubject {
  const { subjectKind } = args;
  return subjectKind === 'work_item'
    ? workItem(args.workItemId, 'workItemId')
    : refOf({ ...args, subjectKind });
}

export function fileDestinationOf(args: FileDestinationArgs): FileSubject {
  const { toKind } = args;
  return toKind === 'work_item'
    ? workItem(args.toWorkItemId, 'toWorkItemId')
    : destinationOf({ ...args, toKind });
}

export function fileArgsOf(subject: FileSubject): Record<string, string> {
  return subject.kind === 'work_item'
    ? { subjectKind: subject.kind, workItemId: subject.id }
    : argsOf(subject);
}

export function fileDestinationArgsOf(subject: FileSubject): Record<string, string> {
  const name =
    subject.kind === 'work_item'
      ? 'WorkItem'
      : `${subject.kind.charAt(0).toUpperCase()}${subject.kind.slice(1)}`;
  return { toKind: subject.kind, [`to${name}Id`]: subject.id };
}
