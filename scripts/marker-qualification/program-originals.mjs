import { createHash } from 'node:crypto';
import { validateImplementationCatalog } from '../event-marker-implementation-assets.mjs';
import { invocationAggregate, validateExecutionCommand } from '../event-marker-evidence-policy.mjs';
const must = (v, r) => {
  if (!v) throw Error('marker_replay_' + r);
};
function sourceRole(suffix) {
  if (suffix === '.ts') return ['coded', 5242880];
  if (suffix === '-input.pcm') return ['pcm', 5242880];
  if (suffix === '-parameters.json') return ['sourceObservation', 196608];
  if (['-source-construction.json.gz', '-source-replay.json.gz'].includes(suffix))
    return ['sourceObservation', 196608];
  if (suffix === '-inventory.json.gz') return ['packet', 196608];
  if (/^-(?:video|audio)-feed(?:-facts.json)?\.gz$/.test(suffix)) return ['feed', 196608];
  if (/^-(?:video|audio)-feed-catalog.json.gz$/.test(suffix)) return ['catalog', 196608];
  if (/^-noise-(42|43)\.pcm$/.test(suffix)) return ['pcm', 2380800];
  if (/^-noise-(42|43)-owner.json$/.test(suffix)) return ['native', 196608];
  if (/^-(?:prebinding(?:-\d+\.bin|\.json)|request-use\.json|metadata-[01](?:-owner)?\.json)$/.test(suffix))
    return ['runtimeBinding', 196608];
}
function processRole(suffix) {
  if (suffix === '-argv.json.gz') return ['argv', 196608];
  if (/^-binding(?:-\d+\.bin|\.json)$/.test(suffix)) return ['runtimeBinding', 196608];
  if (suffix === '-runtime.json') return ['runtimeBinding', 196608];
  if (/^\-maps-(startup|terminal).gz$/.test(suffix)) return ['procMaps', 196608];
  if (suffix === '-native.json.gz') return ['native', 196608];
  if (suffix === '-stderr.gz') return ['stderr', 196608];
  if (suffix === '-progress.gz') return ['progressVideo', 196608];
  if (/^-(stderr|progress)-catalog.json.gz$/.test(suffix)) return ['catalog', 196608];
}
function decoderRole(suffix) {
  if (suffix === '-pcm.raw') return ['pcm', 2572800];
  if (suffix === '-rgb.raw') return ['rgb', 9443];
  if (suffix === '-conservation.json.gz') return ['observation', 196608];
  if (/^-(format|packets|final)-owner.json$/.test(suffix)) return ['native', 196608];
  if (/^-(probe|packets|final-probe|audiometadata|videometadata)-catalog.json.gz$/.test(suffix))
    return ['catalog', 196608];
  const channel = {
    '-probe.gz': 'probe',
    '-final-probe.gz': 'probe',
    '-packets.gz': 'packet',
    '-audiometadata.gz': 'audioMetadata',
    '-videometadata.gz': 'videoMetadata',
  }[suffix];
  if (channel) return [channel, 196608];
}
/** Trusted producing-channel inventory for this finite PROGRAM entrypoint.
 * This is not a role supplied by the record. Every accepted name is generated
 * by one reviewed channel, with its independent retained-file ceiling. */
export function programOriginalRole(name, prefix) {
  must(typeof name === 'string' && name.startsWith(prefix), 'original_channel');
  let suffix = name.slice(prefix.length),
    decode = false;
  if (suffix.startsWith('-decode-')) {
    decode = true;
    suffix = suffix.slice(7);
  }
  const role = (!decode && sourceRole(suffix)) || processRole(suffix) || (decode && decoderRole(suffix));
  if (role) return role;
  throw Error('marker_replay_original_channel');
}
export function checkProgramOriginalRoles(refs, recordKey, invocation) {
  must(invocation?.kind === 'mass' && recordKey === invocation.id + '-program', 'invocation_domain');
  for (const ref of refs) {
    const [role, cap] = programOriginalRole(ref.name, recordKey);
    must(
      ref.role === role && Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= cap,
      'original_role_or_cap:' + ref.name + ':' + ref.role + ':' + role,
    );
  }
}

/** The authenticated producer selects the graph, never an optional original.
 * This public entrypoint always acquires both noise streams and ECS metadata.
 * Smaller E/D component fixtures do not define an accepted Root inventory. */
export function requireProgramFrontdoor(refs, prefix, invocation, deps, binding) {
  const { execution, workload, imageFacts } = deps.intent;
  validateExecutionCommand(execution, workload.originalCommand);
  must(
    execution.domain === 'program' &&
      execution.producer === 'root-program-v1' &&
      execution.retrieval === 'root-originals-v1' &&
      execution.invocation.id === invocation.id &&
      invocation.id === 'mass-320-48000stereo-073' &&
      imageFacts.kind === 'ecrManifestConfig',
    'frontdoor_scope',
  );
  const names = new Set(refs.map((r) => r.name)),
    required = [
      '-prebinding.json',
      '-request-use.json',
      ...binding.artifacts.map((_, i) => '-prebinding-' + i + '.bin'),
      ...['42', '43'].flatMap((seed) => ['-noise-' + seed + '.pcm', '-noise-' + seed + '-owner.json']),
      ...[0, 1].flatMap((i) => ['-metadata-' + i + '.json', '-metadata-' + i + '-owner.json']),
    ];
  for (const suffix of required) must(names.has(prefix + suffix), 'frontdoor_required:' + prefix + suffix);
}

const sha = (b) => createHash('sha256').update(b).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function implementationLedger(serialized, manifest, refs, raws) {
  const budget = manifest.budget;
  must(!Object.hasOwn(serialized.programProof, 'budget'), 'serialized_budget');
  must(
    Array.isArray(budget.implementationAssets) &&
      Array.isArray(budget.implementationUses) &&
      budget.implementationAssets.length <= 256,
    'implementation_ledger',
  );
  const bindingDocument = JSON.parse(raws.get(manifest.recordKey + '-binding.json')),
    closureOriginal = refs.find(
      (r) => r.role === 'runtimeBinding' && r.sha256 === bindingDocument.observerClosureSHA,
    );
  must(closureOriginal, 'implementation_catalog');
  const assets = validateImplementationCatalog(JSON.parse(raws.get(closureOriginal.name)))
    .filter((f) => f.kind === 'implementationCode')
    .map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 }));
  must(
    same(
      budget.implementationAssets,
      assets.map((_, i) => i),
    ) && budget.implementationSetSHA === sha(Buffer.from(JSON.stringify(assets))),
    'implementation_set',
  );
  const assetKeys = new Set(),
    assetBytes = assets.reduce((n, a) => {
      const key = a.sha256 + ':' + a.bytes;
      must(
        !assetKeys.has(key) && Number.isSafeInteger(a.bytes) && a.bytes > 0 && a.bytes <= 196608,
        'implementation_asset',
      );
      assetKeys.add(key);
      return n + a.bytes;
    }, 0);
  must(assetBytes === budget.implementationBytes && assetBytes > 0, 'implementation_charge');
  return { assets, assetBytes };
}
function dependencyBytes(budget, refs) {
  const physicalUses = new Set();
  let logical = 0;
  for (const use of budget.dependencyUses) {
    const fields = use.id.split(':'),
      bytes = Number(fields.pop()),
      hash = fields.pop(),
      physical = hash + ':' + bytes;
    must(
      refs.some((r) => r.role === 'runtimeBinding' && r.bytes === bytes && r.sha256 === hash) &&
        new Set(use.recordings).size === use.recordings.length &&
        use.recordings.length > 0,
      'dependency_use',
    );
    logical += bytes * (use.recordings.length - (physicalUses.has(physical) ? 0 : 1));
    physicalUses.add(physical);
  }
  return logical;
}
function verifyLedger({ budget, ref, uses, refs, numeric, total }) {
  must(
    budget.numericBytes === numeric - ref.bytes &&
      budget.artifactBytes === total - ref.bytes &&
      budget.artifactCap === invocationAggregate('mass') &&
      budget.failureReserve === 65536 &&
      total + budget.reservedOuterBytes <= invocationAggregate('mass') - 65536,
    'budget',
  );
  must(
    uses.length === refs.length &&
      uses.every(
        (u, i) =>
          u.event === i &&
          u.name === refs[i].name &&
          u.role === refs[i].role &&
          u.bytes === refs[i].bytes &&
          u.sha256 === refs[i].sha256,
      ),
    'use_ledger',
  );
}
export function validateProgramBudget({ serialized, ref, manifest, uses, refs, raws, numeric, total }) {
  const budget = manifest.budget;
  const { assets, assetBytes } = implementationLedger(serialized, manifest, refs, raws);
  const logical = dependencyBytes(budget, refs);
  numeric += logical;
  total += logical + assetBytes;
  verifyLedger({ budget, ref, uses, refs, numeric, total });
  return { assets, numeric, total };
}
