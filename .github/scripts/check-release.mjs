import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

try {
  const npmVersion = readJson('package.json').version;
  const tauriVersion = readJson('src-tauri/tauri.conf.json').version;
  const tag = process.argv[2] ?? `v${npmVersion}`;
  const match = /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(tag);
  const prerelease = match?.[1];
  if (match?.[0] !== tag || prerelease?.split('.').some((part) => /^0[0-9]+$/.test(part))) {
    throw new Error(`Invalid release tag: ${JSON.stringify(tag)}. Expected vX.Y.Z or vX.Y.Z-prerelease.`);
  }

  const metadata = JSON.parse(execFileSync('cargo', [
    'metadata', '--locked', '--no-deps', '--format-version', '1',
    '--manifest-path', 'src-tauri/Cargo.toml',
  ], { encoding: 'utf8' }));
  const cargoVersion = metadata.packages.find(({ name }) => name === 'alizarin')?.version;
  const lockedVersion = /^\[\[package\]\]\r?\nname = "alizarin"\r?\nversion = "([^"]+)"$/m
    .exec(readFileSync('src-tauri/Cargo.lock', 'utf8'))?.[1];
  const version = tag.slice(1);
  if ([npmVersion, tauriVersion, cargoVersion, lockedVersion].some((value) => value !== version)) {
    throw new Error(`Version mismatch for ${tag}: package.json=${npmVersion}, tauri.conf.json=${tauriVersion}, Cargo.toml=${cargoVersion}, Cargo.lock=${lockedVersion}.`);
  }

  const commit = git('rev-parse', 'HEAD^{commit}');
  let tagObject = '';
  if (process.argv[3] === '--check-push') {
    const event = readJson(process.env.GITHUB_EVENT_PATH);
    const ref = `refs/tags/${tag}`;
    if (event.ref !== ref || event.created !== true || event.deleted !== false || event.forced !== false) {
      throw new Error('A release requires the initial push of a version tag.');
    }

    tagObject = git('rev-parse', '--verify', ref);
    const tagCommit = git('rev-parse', '--verify', `${ref}^{commit}`);
    const eventCommit = git('rev-parse', '--verify', `${process.env.GITHUB_SHA}^{commit}`);
    if (tagCommit !== commit || eventCommit !== commit || ![tagObject, commit].includes(event.after)) {
      throw new Error('The tag, push event and checked-out commit disagree.');
    }

    try {
      git('merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main');
    } catch {
      throw new Error('The tag must point to a commit already in origin/main.');
    }
  }

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, [
      `tag=${tag}`, `commit=${commit}`, `tag-object=${tagObject}`, `prerelease=${Boolean(prerelease)}`, '',
    ].join('\n'));
  }
  console.log(`Verified ${tag} at ${commit}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
