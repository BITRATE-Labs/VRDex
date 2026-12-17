import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { validateReceipt } from './event-marker-native132-receipt.mjs';

const must = (v, r) => {
    if (!v) throw Error('native_ci_' + r);
  },
  sha = (b) => createHash('sha256').update(b).digest('hex');
const ARCHIVE_CAP = 262144,
  ENGINE_CAP = 8388608;

function tarHeader(h) {
  const text = (x) => x.subarray(0, x.indexOf(0) < 0 ? x.length : x.indexOf(0)).toString(),
    oct = (x) => {
      const s = text(x).trim();
      must(/^[0-7]+$/.test(s), 'archive_octal');
      return parseInt(s, 8);
    };
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  const path = text(h.subarray(0, 100)).replace(/^\.\//, ''),
    size = oct(h.subarray(124, 136));
  must(
    sum === oct(h.subarray(148, 156)) &&
      !text(h.subarray(345, 500)) &&
      [0, 48].includes(h[156]) &&
      /^[a-z0-9][a-z0-9._-]{0,159}$/.test(path) &&
      Number.isSafeInteger(size) &&
      size > 0 &&
      size <= 196608,
    'archive_header'
  );
  return { path, bytes: size };
}

/** One exact inventory member per Engine copy. The 8MiB limit belongs to the
 * entire readback, while each parser owns at most 262144 bytes plus metadata. */
export function inspectEngineArchive(bytes, expected) {
  must(
    bytes instanceof Uint8Array && bytes.length <= ARCHIVE_CAP && bytes.length >= 1536 && bytes.length % 512 === 0,
    'readback_cap'
  );
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    member = tarHeader(b.subarray(0, 512)),
    end = 512 + Math.ceil(member.bytes / 512) * 512;
  must(end + 1024 <= b.length && b.subarray(512 + member.bytes).every((v) => v === 0), 'archive_eof');
  member.offset = 512;
  member.sha256 = sha(b.subarray(512, 512 + member.bytes));
  if (expected)
    must(
      member.path === expected.path &&
        member.bytes <= expected.cap &&
        (!expected.bytes || member.bytes === expected.bytes) &&
        (!expected.sha256 || member.sha256 === expected.sha256),
      'archive_inventory'
    );
  return { schema: 'native-engine-archive-members-v1', bytes: b.length, sha256: sha(b), files: [member] };
}

export async function captureEngineObject(chunks, expected, charge) {
  const parts = [];
  let count = 0,
    header = Buffer.alloc(0),
    checked = false;
  for await (const chunk of chunks) {
    charge(chunk.length);
    must(count + chunk.length <= ARCHIVE_CAP, 'readback_cap');
    const b = Buffer.from(chunk);
    if (!checked) {
      const n = Math.min(512 - header.length, b.length);
      header = Buffer.concat([header, b.subarray(0, n)]);
      if (header.length === 512) {
        const h = tarHeader(header);
        must(
          h.path === expected.path && h.bytes <= expected.cap && (!expected.bytes || h.bytes === expected.bytes),
          'archive_inventory'
        );
        checked = true;
      }
    }
    parts.push(b);
    count += b.length;
  }
  const bytes = Buffer.concat(parts),
    members = inspectEngineArchive(bytes, expected);
  return { bytes, members };
}

function verifyInventoryMember(f) {
  const name = f.path?.slice('native-binding/'.length);
  must(
    f.path === 'native-binding/' + name &&
      /^(?:prelude-original-\d+\.bin|prelude-binding(?:-failure|-failed-\d+|-failed)?\.(?:json|bin)|prelude-receipt\.json)$/.test(
        name
      ) &&
      Number.isSafeInteger(f.bytes) &&
      f.bytes > 0 &&
      f.bytes <= 196608 &&
      /^[0-9a-f]{64}$/.test(f.sha256) &&
      f.role ===
        (name === 'prelude-receipt.json'
          ? 'observation'
          : name === 'prelude-binding-failure.json'
            ? 'native'
            : 'runtimeBinding'),
    'inventory_member'
  );
}

export function validateBindingInventory(bytes) {
  must(bytes.length > 0 && bytes.length <= 65536, 'inventory_cap');
  const inventory = JSON.parse(bytes);
  must(
    inventory.schema === 'native-binding-inventory-v1' &&
      Array.isArray(inventory.files) &&
      inventory.files.length > 0 &&
      inventory.files.length <= 256 &&
      new Set(inventory.files.map((f) => f.path)).size === inventory.files.length,
    'inventory'
  );
  for (const f of inventory.files) verifyInventoryMember(f);
  must(
    inventory.files.some((f) => f.path === 'native-binding/prelude-receipt.json'),
    'inventory_receipt'
  );
  return inventory;
}

const json = (v) => Buffer.from(JSON.stringify(v));
const requireController = (value, reason) => {
  if (!value) throw Error('native_controller_' + reason);
};
const octal = (b) => {
  const s = b.toString('ascii').replace(/\0.*$/, '').trim();
  requireController(/^[0-7]+$/.test(s), 'tar_octal');
  const n = parseInt(s, 8);
  requireController(Number.isSafeInteger(n), 'tar_octal');
  return n;
};
const cstr = (b) => {
  const zero = b.indexOf(0);
  return b.subarray(0, zero < 0 ? b.length : zero).toString('utf8');
};

function readSaveHeader(header, members) {
  const name = cstr(header.subarray(0, 100)),
    prefix = cstr(header.subarray(345, 500)),
    size = octal(header.subarray(124, 136)),
    type = header[156];
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : header[i];
  requireController(
    checksum === octal(header.subarray(148, 156)) &&
      !prefix &&
      /^[a-zA-Z0-9_./-]+$/.test(name) &&
      !name.startsWith('/') &&
      !name.split('/').includes('..') &&
      !members.has(name),
    'tar_header'
  );
  return { name, size, type };
}

function createSaveReader() {
  const CAP = 2147483648,
    PARSER = 1048576,
    whole = createHash('sha256'),
    members = new Map();
  let total = 0,
    pending = Buffer.alloc(0),
    current = null,
    padding = 0,
    zeros = 0,
    ended = false,
    retained = 0,
    memberCount = 0;
  function startMember(header) {
    if (header.every((b) => b === 0)) {
      zeros++;
      ended = zeros >= 2;
      return;
    }
    requireController(!ended && zeros === 0, 'tar_after_eof');
    const { name, size, type } = readSaveHeader(header, members);
    requireController(++memberCount <= 1024, 'tar_member_cap');
    retained += 1024;
    requireController(retained <= PARSER, 'parser_cap');
    if (type === 53) {
      requireController(size === 0 && name.endsWith('/'), 'tar_directory');
      members.set(name, { bytes: 0, sha256: sha(Buffer.alloc(0)), data: null });
      return;
    }
    requireController(type === 0 || type === 48, 'tar_type');
    const keep = !name.endsWith('/layer.tar');
    requireController(!keep || size <= 65536, 'candidate_cap');
    requireController(!keep || retained + size <= PARSER, 'parser_cap');
    current = { name, bytes: size, remaining: size, hash: createHash('sha256'), keep, parts: [] };
    if (size === 0) {
      members.set(name, { bytes: 0, sha256: sha(Buffer.alloc(0)), data: Buffer.alloc(0) });
      current = null;
    }
  }

  function consumeMember(chunk, offset) {
    const take = Math.min(current.remaining, chunk.length - offset),
      b = chunk.subarray(offset, offset + take);
    current.hash.update(b);
    if (current.keep) {
      retained += b.length;
      requireController(retained <= PARSER, 'parser_cap');
      current.parts.push(Buffer.from(b));
    }
    current.remaining -= take;
    offset += take;
    if (current.remaining === 0) {
      padding = (512 - (current.bytes % 512)) % 512;
      members.set(current.name, {
        bytes: current.bytes,
        sha256: current.hash.digest('hex'),
        data: current.keep ? Buffer.concat(current.parts) : null
      });
      current = null;
    }
    return offset;
  }

  function consume(original) {
    const chunk = Buffer.from(original.buffer, original.byteOffset, original.byteLength);
    total += chunk.length;
    requireController(total <= CAP, 'save_cap');
    whole.update(chunk);
    let offset = 0;
    while (offset < chunk.length) {
      if (padding) {
        const n = Math.min(padding, chunk.length - offset);
        requireController(
          chunk.subarray(offset, offset + n).every((b) => b === 0),
          'tar_padding'
        );
        padding -= n;
        offset += n;
        continue;
      }
      if (current) {
        offset = consumeMember(chunk, offset);
        continue;
      }
      const need = 512 - pending.length,
        take = Math.min(need, chunk.length - offset);
      pending = Buffer.concat([pending, chunk.subarray(offset, offset + take)]);
      offset += take;
      if (pending.length !== 512) continue;
      const header = pending;
      pending = Buffer.alloc(0);
      startMember(header);
    }
  }
  function finish(terminal) {
    requireController(
      !current &&
        !padding &&
        pending.length === 0 &&
        ended &&
        terminal?.exitCode === 0 &&
        terminal.signal === null &&
        terminal.stdoutEOF === true &&
        terminal.stderrEOF === true &&
        !terminal.error,
      'save_completion'
    );
    return { members, total, whole };
  }
  return { consume, finish };
}

function readSavedConfiguration(members, imageId) {
  const manifests = JSON.parse(members.get('manifest.json')?.data);
  requireController(Array.isArray(manifests) && manifests.length === 1, 'save_manifest');
  const m = manifests[0],
    configuration = members.get(m.Config);
  requireController(
    configuration?.data &&
      m.Config === imageId.replace(/^sha256:/, '') + '.json' &&
      configuration.sha256 === imageId.replace(/^sha256:/, ''),
    'save_config'
  );
  return { m, configuration };
}

function checkSavedLayers(members, m, config) {
  m.Layers.forEach((name, i) =>
    requireController(members.get(name)?.sha256 === config.rootfs.diff_ids[i].replace(/^sha256:/, ''), 'layer_diffid')
  );
  const allowed = new Set(['manifest.json', 'repositories', m.Config, ...m.Layers]);
  for (const name of m.Layers) {
    const directory = name.slice(0, name.lastIndexOf('/') + 1);
    for (const suffix of ['', 'json', 'VERSION']) allowed.add(directory + suffix);
  }
  for (const [name] of members) requireController(allowed.has(name), 'save_member');
}

/** R76 S3: bounded streaming classic Docker save. Only manifest/config/small
 * metadata occupy the <=1MiB parser; full layer tar bytes enter independent
 * hashes without rootfs extraction or a whole save file. */
export async function scanDockerSave(chunks, { imageId, inspect, terminal, check = () => {} }) {
  const reader = createSaveReader();
  for await (const original of chunks) {
    check();
    reader.consume(original);
  }
  const { members, total, whole } = reader.finish(terminal);
  const { m, configuration } = readSavedConfiguration(members, imageId);
  const config = JSON.parse(configuration.data),
    observed = JSON.parse(inspect);
  requireController(
    observed.length === 1 &&
      observed[0].Id === imageId &&
      same(observed[0].RootFS?.Layers, config.rootfs?.diff_ids) &&
      m.Layers.length === config.rootfs.diff_ids.length &&
      config.os === 'linux' &&
      config.architecture === 'amd64',
    'save_inspect'
  );
  checkSavedLayers(members, m, config);
  return {
    kind: 'localUnpublishedImage',
    localImageId: imageId,
    configSHA: configuration.sha256,
    configBytes: configuration.bytes,
    diffIdsSHA: sha(json(config.rootfs.diff_ids)),
    diffIds: config.rootfs.diff_ids,
    outerImageEvidenceId: 'image',
    archive: { bytes: total, sha256: whole.digest('hex'), complete: true },
    inspect: { bytes: inspect.length, sha256: sha(inspect) },
    originals: {
      configUTF8: configuration.data.toString(),
      manifestUTF8: members.get('manifest.json').data.toString(),
      inspectUTF8: inspect.toString(),
      layers: m.Layers.map((name) => ({ name, bytes: members.get(name).bytes, sha256: members.get(name).sha256 })),
      terminal
    }
  };
}

function checkCiArchive(image, o) {
  requireController(
    image.kind === 'localUnpublishedImage' &&
      o &&
      sha(Buffer.from(o.configUTF8)) === image.configSHA &&
      Buffer.byteLength(o.configUTF8) === image.configBytes &&
      sha(Buffer.from(o.inspectUTF8)) === image.inspect.sha256 &&
      image.archive.complete === true &&
      image.archive.bytes <= 2147483648 &&
      o.terminal.exitCode === 0 &&
      o.terminal.signal === null &&
      o.terminal.stdoutEOF === true &&
      o.terminal.stderrEOF === true,
    'ci_image'
  );
}

function checkCiLayers(image, o) {
  const config = JSON.parse(o.configUTF8),
    inspectedImage = JSON.parse(o.inspectUTF8),
    saved = JSON.parse(o.manifestUTF8);
  requireController(
    config.architecture === 'amd64' &&
      config.os === 'linux' &&
      same(config.rootfs.diff_ids, image.diffIds) &&
      sha(json(config.rootfs.diff_ids)) === image.diffIdsSHA &&
      inspectedImage.length === 1 &&
      inspectedImage[0].Id === image.localImageId &&
      same(inspectedImage[0].RootFS.Layers, image.diffIds) &&
      saved.length === 1 &&
      saved[0].Config === image.configSHA + '.json' &&
      same(
        saved[0].Layers,
        o.layers.map((l) => l.name)
      ) &&
      same(
        o.layers.map((l) => 'sha256:' + l.sha256),
        image.diffIds
      ),
    'ci_image'
  );
}

function checkCiContainer(I, Q, L, image, container) {
  requireController(
    Q.kind === 'docker-create' &&
      Q.command === 'docker' &&
      Q.args.filter((a) => a === 'VRDEX_NATIVE_BINDING_CONTEXT=/run/vrdex-native/context.json').length === 1 &&
      Q.args.filter((a) => a === `type=bind,source=${I.transport.hostPath},target=/run/vrdex-native/context.json,readonly`)
        .length === 1 &&
      Q.args.includes(image.localImageId) &&
      container.length === 1 &&
      container[0].Image === image.localImageId &&
      container[0].Id === L.createdId &&
      container[0].State.ExitCode === 0 &&
      container[0].State.Running === false &&
      L.metadata?.kind === 'local-notApplicable',
    'ci_join'
  );
}

export async function verifyCiReadback({ I, Q, L, image, readRef }) {
  checkCiArchive(image, image.originals);
  checkCiLayers(image, image.originals);
  const container = JSON.parse(await readRef(L.containerReadbackRef, 196608)),
    cleanup = JSON.parse(await readRef(L.cleanupRef, 196608));
  checkCiContainer(I, Q, L, image, container);
  requireController(
    cleanup.schema === 'native-docker-cleanup-v1' &&
      cleanup.ownedName.stdout === '' &&
      cleanup.ownedId.stdout === '' &&
      [cleanup.remove, cleanup.ownedName, cleanup.ownedId].every(
        (r) => r.code === 0 && r.signal === null && r.failure === null
      ),
    'ci_join'
  );
}

function checkCopyCommand(c, L) {
  requireController(
    same(c.request, ['cp', L.createdId + ':/tmp/event-capacity-ci-native/' + c.path, '-']) &&
      c.terminal.exitCode === 0 &&
      c.terminal.signal === null &&
      c.terminal.stdoutEOF &&
      c.terminal.stderrEOF &&
      !c.terminal.error &&
      Buffer.byteLength(c.stderrUTF8) <= 131072,
    'native132_owner'
  );
}

async function readEngineCopies(readback, L, inventory, readRef) {
  let combined = 0;
  const bodies = new Map(),
    archiveIds = new Set();
  for (const c of readback.copies) {
    checkCopyCommand(c, L);
    const archive = await readRef(c.archiveRef, 262144);
    combined += archive.length;
    requireController(combined <= ENGINE_CAP, 'native132_cap');
    const f = inventory.files.find((f) => f.path === c.path),
      expected = {
        ...f,
        path: c.path.split('/').at(-1),
        cap: c.path === 'native-binding/inventory.json' ? 65536 : c.path === 'receipt.json' ? 131072 : 196608
      },
      member = inspectEngineArchive(archive, expected).files[0],
      body = archive.subarray(member.offset, member.offset + member.bytes);
    requireController(
      c.bodyRef.id === c.path && c.bodyRef.bytes === body.length && c.bodyRef.sha256 === sha(body),
      'native132_member'
    );
    bodies.set(c.path, body);
    archiveIds.add(c.archiveRef.id ?? c.archiveRef.name);
  }
  return { combined, bodies, archiveIds };
}

function checkPrelude(bodies, binding, budget) {
  const prelude = JSON.parse(bodies.get('native-binding/prelude-receipt.json')),
    observation = JSON.parse(bodies.get('native-binding/prelude-binding.json'));
  requireController(
    prelude.schema === 'native-binding-prelude-v1' &&
      prelude.kind === 'Unproven' &&
      prelude.measurementAdmitted === false &&
      prelude.nativeBindingVerified === false &&
      prelude.loaderComplete === false &&
      same(prelude.budget, budget) &&
      observation.candidateSHA === binding.candidateSHA &&
      observation.contextSHA === binding.contextSHA &&
      observation.manifestSHA === binding.manifestSHA,
    'native132_prelude'
  );
}

export async function verifyNative132Readback({ L, readRef, sourceBodies, binding, budget }) {
  const readback = JSON.parse(await readRef(L.readbackRef, 196608)),
    inventoryBytes = await readRef(L.inventoryRef, 65536),
    inventory = validateBindingInventory(inventoryBytes),
    paths = ['native-binding/inventory.json', 'receipt.json', ...inventory.files.map((f) => f.path)];
  requireController(
    readback.schema === 'native132-engine-readback-v1' &&
      same(readback.inventoryRef, L.inventoryRef) &&
      same(readback.nativeReceiptRef, L.nativeReceiptRef) &&
      same(readback.preludeReceiptRef, L.preludeReceiptRef) &&
      same(
        readback.copies.map((c) => c.path),
        paths
      ),
    'native132_inventory'
  );
  const { combined, bodies, archiveIds } = await readEngineCopies(readback, L, inventory, readRef);
  requireController(
    combined === readback.combinedArchiveBytes && bodies.get('native-binding/inventory.json').equals(inventoryBytes),
    'native132_charge'
  );
  validateReceipt(
    bodies.get('receipt.json').toString(),
    JSON.parse(sourceBodies.get('.github/scripts/restream-native-names.json'))
  );
  checkPrelude(bodies, binding, budget);
  for (const [i, a] of binding.artifacts.entries()) {
    const b = bodies.get('native-binding/prelude-original-' + i + '.bin');
    requireController(b && b.length === a.bytes && sha(b) === a.sha256, 'native132_binding_original');
  }
  return { combined, archiveIds };
}
