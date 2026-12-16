'use client';

// The Functional areas view's two reads (_plans/initiatives-and-epics/detailed-design-stage3.md,
// chunk 5 "API"): a repository's code map with the work on each area
// (`/api/in-flight/areas`), and the answer for an area and everything under
// it, or for the whole repository (`/areas/answer`).
//
// - Live as the line is: `revision` is the line's re-read (`useInFlight`'s
//   `changes.seq`, moved by the room's events and the minute re-read), and
//   each one reads both again. What is on screen stays until the new answer
//   comes, so a re-read does not blank the view.
// - A repository in the link that is not the customer's (404) falls back to
//   the api's choice, and says so; an area no longer in the code map (404)
//   says when the map was read (`details.refreshedAt`).
// - Across repositories (stage 4, 10): the areas read is the api's first
//   repository's, for the tabs and the capabilities; the answer is the
//   capability's (`/areas/capability`), the link's or else the first.

import type {
  InFlightAreaAnswer,
  InFlightAreas,
  InFlightCapabilityAnswer,
  InFlightDone,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';
import {
  fetchInFlightAreaAnswer,
  fetchInFlightAreas,
  fetchInFlightCapabilityAnswer,
} from '@/dispatch/lib/inFlightClient';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';

import { capabilityShown } from './areasModel';

export interface AreasQuery {
  readonly customerId: string;
  /** The product picked in the header; null or absent: the whole customer. */
  readonly productId?: string | null;
  /** The link's repository; null: the api picks the first with a code map. */
  readonly repositoryId: string | null;
  readonly areaId: string | null;
  readonly done: InFlightDone | null;
  /** Moves on every re-read of the line: read again. */
  readonly revision: number;
  /** Across repositories: `areaId` names a capability, and no repository is asked for. */
  readonly across?: boolean;
}

export interface AreasRead {
  readonly areas: InFlightAreas | null;
  /** The link named a repository that is not the customer's. */
  readonly unknownRepository: boolean;
  readonly answer: InFlightAreaAnswer | null;
  /** The link's area is not in the code map; when the map was read. */
  readonly goneArea: { readonly areaId: string; readonly refreshedAt: string | null } | null;
  /** Across repositories: the answer for the capability shown. */
  readonly capabilityAnswer: InFlightCapabilityAnswer | null;
  readonly failed: string | null;
}

function isNotFound(error: unknown): error is BrowserApiError {
  return error instanceof BrowserApiError && error.status === 404;
}

function refreshedAtOf(error: BrowserApiError): string | null {
  const details = error.details as { refreshedAt?: unknown } | undefined;
  return typeof details?.refreshedAt === 'string' ? details.refreshedAt : null;
}

// Each read keeps the revision it answered, which re-read it came from.
interface AreasState {
  readonly key: string;
  readonly revision: number;
  readonly areas: InFlightAreas | null;
  readonly unknownRepository: boolean;
  readonly failed: string | null;
}

interface AnswerState {
  readonly key: string;
  readonly revision: number;
  readonly answer: InFlightAreaAnswer | null;
  readonly goneArea: AreasRead['goneArea'];
  readonly failed: string | null;
}

interface CapabilityState {
  readonly key: string;
  readonly revision: number;
  readonly answer: InFlightCapabilityAnswer | null;
  readonly failed: string | null;
}

// A read that failed keeps what the same query last answered.
function failedRead(
  read: Pick<AreasState, 'key' | 'revision' | 'unknownRepository'>,
  error: unknown,
): (was: AreasState | null) => AreasState {
  return (was) => ({
    ...read,
    areas: was?.key === read.key ? was.areas : null,
    failed: errorMessage(error, 'The api did not answer.'),
  });
}

export function useInFlightAreas(query: AreasQuery): AreasRead {
  const api = useBrowserApi();
  const { customerId, areaId, done, revision } = query;
  const productId = query.productId ?? null;
  // Whose work a read is: the customer's, or one product's of it.
  const scope = productId === null ? customerId : `${customerId}/${productId}`;
  const across = query.across === true;
  const repositoryId = across ? null : query.repositoryId;
  const [areasState, setAreasState] = useState<AreasState | null>(null);
  const [answerState, setAnswerState] = useState<AnswerState | null>(null);
  const [capabilityState, setCapabilityState] = useState<CapabilityState | null>(null);

  // What a read is for; the revision is not part of it, so a re-read keeps
  // what is on screen until it answers.
  const areasKey = `${scope}|${repositoryId ?? ''}|${done ?? ''}`;
  const areas = areasState?.key === areasKey ? areasState : null;
  const shown = areas?.areas ?? null;
  const shownRepository = !across && shown?.hasCodeMap === true ? shown.repositoryId : null;
  const answerKey = `${scope}|${shownRepository ?? ''}|${areaId ?? ''}|${done ?? ''}`;
  const capabilityId = across
    ? (capabilityShown(shown?.capabilities ?? [], areaId)?.id ?? null)
    : null;
  const capabilityKey = `${scope}|${capabilityId ?? ''}|${done ?? ''}`;

  useEffect(() => {
    let live = true;
    const read = (repository: string | null, unknownRepository: boolean): void => {
      fetchInFlightAreas(api, { customerId, productId, repositoryId: repository, done }).then(
        (fresh) => {
          if (live) {
            setAreasState({
              key: areasKey,
              revision,
              areas: fresh,
              unknownRepository,
              failed: null,
            });
          }
        },
        (error: unknown) => {
          if (!live) return;
          if (repository !== null && isNotFound(error)) {
            read(null, true);
            return;
          }
          setAreasState(failedRead({ key: areasKey, revision, unknownRepository }, error));
        },
      );
    };
    read(repositoryId, false);
    return () => {
      live = false;
    };
  }, [api, customerId, productId, repositoryId, done, revision, areasKey]);

  useEffect(() => {
    if (shownRepository === null) return;
    let live = true;
    fetchInFlightAreaAnswer(api, {
      customerId,
      productId,
      repositoryId: shownRepository,
      areaId,
      done,
    }).then(
      (answer) => {
        if (live)
          setAnswerState({ key: answerKey, revision, answer, goneArea: null, failed: null });
      },
      (error: unknown) => {
        if (!live) return;
        const gone =
          areaId !== null && isNotFound(error)
            ? { areaId, refreshedAt: refreshedAtOf(error) }
            : null;
        setAnswerState({
          key: answerKey,
          revision,
          answer: null,
          goneArea: gone,
          failed: gone === null ? errorMessage(error, 'The api did not answer.') : null,
        });
      },
    );
    return () => {
      live = false;
    };
  }, [api, customerId, productId, shownRepository, areaId, done, revision, answerKey]);

  useEffect(() => {
    if (capabilityId === null) return;
    let live = true;
    fetchInFlightCapabilityAnswer(api, { customerId, productId, capabilityId, done }).then(
      (answer) => {
        if (live) setCapabilityState({ key: capabilityKey, revision, answer, failed: null });
      },
      (error: unknown) => {
        if (!live) return;
        // Keeps what the same capability last answered.
        setCapabilityState((was) => ({
          key: capabilityKey,
          revision,
          answer: was?.key === capabilityKey ? was.answer : null,
          failed: errorMessage(error, 'The api did not answer.'),
        }));
      },
    );
    return () => {
      live = false;
    };
  }, [api, customerId, productId, capabilityId, done, revision, capabilityKey]);

  const answer = answerState?.key === answerKey ? answerState : null;
  const capability = across && capabilityState?.key === capabilityKey ? capabilityState : null;
  return {
    areas: shown,
    unknownRepository: areas?.unknownRepository ?? false,
    answer: answer?.answer ?? null,
    goneArea: answer?.goneArea ?? null,
    capabilityAnswer: capability?.answer ?? null,
    failed: areas?.failed ?? (across ? capability?.failed : answer?.failed) ?? null,
  };
}
