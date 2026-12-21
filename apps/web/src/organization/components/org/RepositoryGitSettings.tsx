'use client';

// A repository's git settings, on the Organisation page (`GET` / `PUT /api/repositories/:id/git`):
// the branch its change requests land on, who Rogo's commits there are by (blank: Rogo Bot), and
// the folder its CR branches are cut under. A change applies to change requests created after it.

import type { RepositoryGit, RepositoryGitBody } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { BrowserApiError, browserFetch, useBrowserApi } from '@/shared/lib/browserApi';

type FieldName = Exclude<keyof RepositoryGitBody, 'allowDirectMerge'>;
type Draft = Record<FieldName, string>;

const EMPTY: Draft = { targetBranch: '', authorName: '', authorEmail: '', crBranchPrefix: '' };

function draftOf(git: RepositoryGit): Draft {
  return {
    targetBranch: git.targetBranch,
    authorName: git.authorName ?? '',
    authorEmail: git.authorEmail ?? '',
    crBranchPrefix: git.crBranchPrefix,
  };
}

function fieldRefusals(error: unknown): Partial<Record<FieldName, string>> {
  if (!(error instanceof BrowserApiError)) return {};
  const details = error.details as { fields?: Partial<Record<FieldName, string>> } | undefined;
  return details?.fields ?? {};
}

export function RepositoryGitSettings({
  repositoryId,
  repositoryName,
}: {
  readonly repositoryId: string;
  readonly repositoryName: string;
}) {
  const api = useBrowserApi();
  const router = useRouter();
  const id = useId();
  const path = `/api/repositories/${repositoryId}/git`;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [directMerge, setDirectMerge] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusals, setRefusals] = useState<Partial<Record<FieldName, string>>>({});

  const openDialog = async () => {
    setOpen(true);
    setError(null);
    setRefusals({});
    setLoading(true);
    try {
      const res = await browserFetch<{ data: RepositoryGit }>(api, path);
      setDraft(draftOf(res.data));
      setDirectMerge(res.data.allowDirectMerge);
    } catch (error_) {
      setError(errorMessage(error_));
    }
    setLoading(false);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setRefusals({});
    const body: RepositoryGitBody = {
      targetBranch: draft.targetBranch,
      authorName: draft.authorName.trim() === '' ? null : draft.authorName,
      authorEmail: draft.authorEmail.trim() === '' ? null : draft.authorEmail,
      crBranchPrefix: draft.crBranchPrefix,
      ...(directMerge !== null && { allowDirectMerge: directMerge }),
    };
    try {
      await browserFetch<{ data: RepositoryGit }>(api, path, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      setOpen(false);
      router.refresh();
    } catch (error_) {
      setRefusals(fieldRefusals(error_));
      setError(errorMessage(error_));
    }
    setSaving(false);
  };

  const field = (name: FieldName, label: string, hint: string, placeholder?: string) => {
    const value = new Map(Object.entries(draft)).get(name) ?? '';
    const refused = new Map(Object.entries(refusals)).get(name);
    return (
      <Field>
        <Label htmlFor={`${id}-${name}`}>{label}</Label>
        <Input
          id={`${id}-${name}`}
          value={value}
          placeholder={placeholder}
          aria-invalid={refused !== undefined}
          disabled={loading || saving}
          onChange={(e) => {
            setDraft({ ...draft, [name]: e.target.value });
          }}
        />
        <FieldHint tone={refused === undefined ? 'muted' : 'error'}>{refused ?? hint}</FieldHint>
      </Field>
    );
  };

  return (
    <>
      <Button
        variant="link"
        size="sm"
        className="h-auto px-1 py-0"
        onClick={() => {
          void openDialog();
        }}
      >
        Git settings
      </Button>
      {/* Mounted only while open: the page lists many repositories. */}
      {open && (
        <Dialog
          open={open}
          onClose={() => {
            setOpen(false);
          }}
          title={`Git settings — ${repositoryName}`}
        >
          <form
            className="flex w-[min(90vw,28rem)] flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {error !== null && <Banner tone="destructive">{error}</Banner>}
            {field(
              'targetBranch',
              'Merge into',
              'The branch change requests are cut from and land on.',
              'develop',
            )}
            {field(
              'crBranchPrefix',
              'CR branch folder',
              `Change request branches are named ${draft.crBranchPrefix || 'feature'}/cr-<n>-<slug>.`,
              'feature',
            )}
            {field('authorName', 'Commit author name', 'Blank: Rogo Bot.', 'Rogo Bot')}
            {field(
              'authorEmail',
              'Commit author email',
              'Blank: Rogo Bot.',
              'rogo-bot@example.com',
            )}
            <Field>
              <Checkbox
                label="Merge approved change requests"
                checked={directMerge === true}
                disabled={loading || saving || directMerge === null}
                onCheckedChange={setDirectMerge}
              />
              <FieldHint>
                {directMerge === true
                  ? `Once a person approves it, a change request lands as one commit on ${draft.targetBranch || 'the target branch'}.`
                  : 'A change request stops at its pushed branch (or a pull request on GitHub); a person merges it.'}
              </FieldHint>
            </Field>
            <p className="text-xs text-muted-foreground">
              Applies to change requests created from now on; one already started keeps its branch.
              Merging is decided when each change request closes.
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={loading || saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
