// Narrow construction/command seam for consumers that need raw Git reads.
// Parsed SimpleGit operations remain an infrastructure detail of their owner.
export interface GitRawClient {
  raw(args: string[]): Promise<string>;
}
export interface GitRawExecution {
  client(baseDir?: string, options?: { config?: string[] }): GitRawClient;
}
