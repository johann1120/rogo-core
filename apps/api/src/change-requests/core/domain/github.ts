// GitHub naming, as it reaches Rogo. A push webhook names the repository by
// `owner/name` (`repository.full_name`); Rogo stores the clone URL. These are
// the URL spellings that full name can have been registered under.
export function githubRepoUrls(fullName: string): string[] {
  const base = `https://github.com/${fullName}`;
  return [base, `${base}.git`];
}
