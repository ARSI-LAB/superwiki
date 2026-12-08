import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  atomicJson,
  digest,
  readJson,
} from '../src/ingest/common.mjs';

const repositoryPattern = /^[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*$/i;
const shaPattern = /^[0-9a-f]{40}$/;
const roleNames = ['learning', 'replay'];
const prId = (row) => row.repository.toLowerCase() + '#' + row.number;

function identity({ repository, number, mergeSha }) {
  if (
    !repositoryPattern.test(repository) ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    !shaPattern.test(mergeSha)
  )
    throw Error(
      'Expected a merged PR identity with repository, number and merge SHA',
    );
  return { repository: repository.toLowerCase(), number, mergeSha };
}

function includes(rows, pr) {
  return rows.some(
    (row) => prId(pr) === prId(row) || row.mergeSha === pr.mergeSha,
  );
}

export function allows(roles, name, row) {
  return !includes(
    roles[name === 'learning' ? 'replay' : 'learning'],
    identity(row),
  );
}

// Record both keys, including additional same-role fork aliases of a merge.
export function reserve(roles, added) {
  const next = { learning: [...roles.learning], replay: [...roles.replay] };
  for (const name of roleNames) {
    for (const data of added[name]) {
      const row = identity(data);
      if (!allows(next, name, row))
        throw Error('PR already reserved for the opposite role: ' + prId(row));
      if (
        !next[name].some(
          (old) => prId(old) === prId(row) && old.mergeSha === row.mergeSha,
        )
      )
        next[name].push(row);
    }
  }
  return next;
}

function trainedPrs(ids, target) {
  return ids.flatMap((id) => {
    if (id.startsWith('wiki/')) return [];
    const match = /^([^#]+)#([1-9]\d*)$/.exec(id);
    if (!match || match[1].toLowerCase() !== target.toLowerCase())
      throw Error('Learning PR has no identity on the selected target');
    return [{ repository: target, number: Number(match[2]) }];
  });
}

export function collectionRoles(metadata, manifest, sources, target) {
  if (metadata.trainingRepository.toLowerCase() !== target.toLowerCase())
    throw Error('Prepared collection belongs to another training target');
  const replay = manifest.cases.map((c) => {
    const row = metadata.replay.find(
      (r) =>
        String(r.number) === c.id &&
        r.repository.toLowerCase() === metadata.repository.toLowerCase() &&
        r.headSha === c.headSha &&
        r.baseSha === c.baseSha,
    );
    if (!row)
      throw Error('Missing held-out PR identity for prepared case ' + c.id);
    return identity(row);
  });
  if (
    new Set(replay.map(prId)).size !== replay.length ||
    new Set(replay.map((r) => r.mergeSha)).size !== replay.length
  )
    throw Error('Duplicate held-out PR identity in the prepared cohort');
  const learning = trainedPrs(sources, target).map((pr) => {
    const row = metadata.learning.find((r) => prId(r) === prId(pr));
    if (!row) throw Error('Missing learning PR identity for ' + prId(pr));
    return identity(row);
  });
  return { learning, replay };
}

const empty = () => ({ learning: [], replay: [] });
const rolePath = (dir, target) =>
  join(dir, 'pr-roles-' + digest(target.toLowerCase()).slice(0, 12) + '.json');

export async function saveRoles(dir, target, roles) {
  await atomicJson(rolePath(dir, target), {
    version: 1,
    target: target.toLowerCase(),
    ...roles,
  });
}

async function dirs(path) {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function loadRoles(dir, target) {
  const stored = await readJson(rolePath(dir, target));
  if (stored) {
    if (stored.version !== 1 || stored.target !== target.toLowerCase())
      throw Error('Invalid target role ledger');
    return reserve(empty(), stored);
  }
  let roles = empty();
  const runs = await dirs(join(dir, 'runs'));
  for (const run of runs) {
    const folder = join(dir, 'runs', run),
      plan = await readJson(join(folder, 'source.json'));
    if (plan?.prRoles && plan.target.toLowerCase() === target.toLowerCase())
      roles = reserve(roles, plan.prRoles);
  }
  return roles;
}
