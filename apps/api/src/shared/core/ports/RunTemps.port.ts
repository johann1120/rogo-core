export interface RunTemp {
  readonly dir: string;
  readonly release: () => Promise<boolean>;
}

export type OpenRunTemp = (root?: string) => RunTemp;

let _impl: OpenRunTemp | undefined;

export function registerRunTemps(impl: OpenRunTemp): void {
  _impl = impl;
}

export const openRunTemp: OpenRunTemp = (root) => {
  if (!_impl) {
    throw new Error('Run temps not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl(root);
};
