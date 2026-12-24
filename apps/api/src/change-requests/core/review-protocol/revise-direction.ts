export interface ReviseDirection {
  // The direction itself.
  readonly direction: string;
  // How a finding it cannot or should not fix is answered.
  readonly answers: string;
  // What the locations a finding cites are to the fix.
  readonly citedLocations: string;
}
