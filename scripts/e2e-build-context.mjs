/* eslint-disable security/detect-non-literal-fs-filename -- fixed source inputs and private runner-owned state directory */
// Keep canonical checks values out of every managed build context, even when
// envPath lives below a COPYed source folder. Dockerfile-specific ignore files
// accompany private Dockerfile copies; the governed checkout is never edited.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const [rootInput, stateInput, envPath = '.env'] = process.argv.slice(2);
function refuse(message) {
  throw new Error(`managed build context: ${message}`);
}
function validateEnvPath(value) {
  if (
    !value ||
    path.posix.isAbsolute(value) ||
    value.endsWith('/') ||
    value
      .split('/')
      .some((part) => part === '' || part === '.' || part === '..' || part.trim() !== part)
  ) {
    refuse('checks env path must be normalized and relative');
  }
  // Dockerignore syntax has negation, comments, patterns and line trimming.
  // Refuse ambiguous names before Docker instead of silently broadening or
  // failing the exact-file exclusion. Ordinary nested paths/spaces are valid.
  if (
    ['*', '?', '[', ']', '!', '#', '\\'].some((character) => value.includes(character)) ||
    [...value].some(
      (character) => character.codePointAt(0) < 32 || character.codePointAt(0) === 127,
    )
  ) {
    refuse('checks env path has a Dockerignore metacharacter or control character');
  }
}
function optionalIgnore(file) {
  try {
    if (lstatSync(file).isSymbolicLink()) refuse('source Dockerignore must not be a symlink');
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}
function writePrivate(file, content) {
  try {
    if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) {
      refuse('private build input is not a regular file');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  writeFileSync(file, content, { mode: 0o600 });
  chmodSync(file, 0o600);
}
try {
  validateEnvPath(envPath);
  const root = realpathSync(rootInput);
  const state = realpathSync(stateInput);
  if (state === root || state.startsWith(`${root}${path.sep}`))
    refuse('private state is inside the checkout');
  const directory = path.join(state, 'build');
  try {
    if (lstatSync(directory).isSymbolicLink())
      refuse('private build directory must not be a symlink');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  mkdirSync(directory, { mode: 0o700, recursive: true });
  chmodSync(directory, 0o700);
  const rootIgnore = optionalIgnore(path.join(root, '.dockerignore'));
  for (const service of ['api', 'web']) {
    const relative = `apps/${service}/Dockerfile`;
    if ([relative, `${relative}.dockerignore`, '.dockerignore'].includes(envPath)) {
      refuse('checks env path replaces a required build input');
    }
    const source = path.join(root, relative);
    if (lstatSync(source).isSymbolicLink()) refuse('source Dockerfile must not be a symlink');
    const target = path.join(directory, `${service}.Dockerfile`);
    const specific = optionalIgnore(`${source}.dockerignore`);
    // Put mandatory exclusions LAST: neither a root nor a file-specific
    // negated pattern may re-include the canonical file or another env copy.
    const ignore = `${rootIgnore}\n${specific}\n# Managed checks: never sent to the builder\n.env\n.env.*\n**/.env\n**/.env.*\n/${envPath}\n`;
    writePrivate(target, readFileSync(source));
    writePrivate(`${target}.dockerignore`, ignore);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
