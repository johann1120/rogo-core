export function needsReply(prompt: string): string {
  const served = [...prompt.matchAll(/^- (DW\d+): /gm)].map((match) => match[1]);
  const lines = served.length === 0 ? [undefined] : served;
  return JSON.stringify({
    needs: lines.map((doneWhen, index) => ({
      title: `Need ${String(index + 1)}`,
      statement: ['The owner can see that it works.'],
      acceptanceCriteria: [{ criterion: 'The page shows the result.', shape: 'example' }],
      ...(doneWhen !== undefined && { doneWhen }),
    })),
  });
}
