// Explicit simulated filesystem/process effects. The production acquisition,
// all guards, private handles, encode/decode, clocks and classifiers run intact.
import { readFile, stat as realStat } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { parseElfIdentity } from '../../scripts/event-marker-runtime-observer.mjs';
import { PROGRAM_GUARDS, PROGRAM_SOURCE_CONTRACT } from '../../scripts/event-marker-program-guards.mjs';
import { openNativeBindingDependencies } from '../../scripts/event-marker-native-binding.mjs';
import { createQualificationOwner } from '../../scripts/marker-qualification/owner.mjs';
import { inventoryProgramTransport, replayProgramDemux } from '../../scripts/event-marker-conservation.mjs';
import { fakeProgramTransport, fakeProgramNativeLogs } from './marker-program-transport.mjs';
import {
  collectImplementationCatalog,
  compactImplementationCatalog,
  IMPLEMENTATION_ROOTS,
  PROGRAM_BUILTINS
} from '../../scripts/event-marker-implementation-assets.mjs';
import {
  makeNativeCandidate,
  imageFactsFromEcr,
  nativeArtifact
} from '../../scripts/event-marker-native-controller.mjs';
import { prepareEcsNativeLaunch } from '../../scripts/event-marker-native-ecs-controller.mjs';
import { packNativeCatalog } from '../../scripts/event-marker-native-catalog.mjs';
import { PROGRAM_AUTHORITY_REFS } from '../../scripts/event-marker-program-contract.mjs';
import { producerSourcePaths } from '../../scripts/event-marker-authority-closure.mjs';
import { NATIVE_POLICY, LEGACY_POLICY, NATIVE132_COMMAND } from '../../scripts/event-marker-evidence-policy.mjs';
import { captureRawMembers } from '../../scripts/event-marker-raw-capture.mjs';
export const sha = (b) => createHash('sha256').update(b).digest('hex');
const json = (x) => Buffer.from(JSON.stringify(x));

function createNativeObjects(files, audit, nativeObjectCount) {
  const objects = [];
  const criticalNames = [
    'ffmpeg',
    'ffprobe',
    'libavcodec',
    'libavformat',
    'libavfilter',
    'libavutil',
    'libswresample',
    'libswscale',
    'libx264'
  ];
  const platformNames = Array.from(
    { length: nativeObjectCount - criticalNames.length },
    (_, i) => 'libSIMULATED-platform-dependency-' + String(i).padStart(3, '0')
  );
  for (const [i, semantic] of [...criticalNames, ...platformNames].entries()) {
    const critical = i < criticalNames.length;
    const raw = Buffer.alloc(128);
    raw.set([127, 69, 76, 70, 2, 1, 1]);
    raw.writeUInt16LE(3, 16);
    raw.writeUInt16LE(62, 18);
    raw.writeBigUInt64LE(64n, 32);
    raw.writeUInt16LE(56, 54);
    raw.writeUInt16LE(1, 56);
    raw.writeUInt32LE(1, 64);
    raw.writeBigUInt64LE(128n, 96);
    raw[127] = i;
    const path = i < 2 ? '/usr/bin/' + semantic : '/usr/lib/x86_64-linux-gnu/' + semantic + '.so.1.2.3';
    files.set(path, raw);
    objects.push({
      id: critical ? semantic : 'n' + i,
      ...(critical ? { semantic } : {}),
      partition: critical ? 'critical' : 'platform',
      path,
      aliases: [path],
      links: [],
      bytes: raw.length,
      sha256: sha(raw),
      elf: parseElfIdentity(raw),
      provenanceRef: audit,
      ...(critical ? { sourceBuildRef: audit } : {})
    });
  }
  return objects;
}

function createExecution(domain, policy, invocationId) {
  return {
    schema: 'native-execution-v1',
    domain,
    producer: domain === 'program' ? 'root-program-v1' : 'ci-native132-v1',
    retrieval: domain === 'program' ? 'root-originals-v1' : 'engine-binding-v1',
    policy,
    invocation: { id: domain === 'program' ? invocationId : 'prelude', kind: 'mass' }
  };
}

function createNativeProfile({ policy, audit, objects, mutateProfile, nativeCatalogFloorBytes }) {
  const profile = {
    evidencePolicy: policy,
    schema: 'native-profile-v2',
    assuranceBasis: 'trustedStackMeasurement',
    requiredGuards: PROGRAM_GUARDS,
    platformAssumptionsRef: audit,
    sourceAuditRef: audit,
    objects,
    executable: { id: 'ffmpeg', path: '/usr/bin/ffmpeg' },
    environment: { PATH: '/usr/bin' },
    platform: {
      loader: 'standard-elf',
      view: {
        kind: 'stable-overlay',
        identityRule: 'named-alias-under-approved-mount',
        auditRef: audit,
        rootFilesystem: 'overlay',
        devicePolicy: 'retain-overlay-disagreement',
        mounts: [
          {
            mount: '/',
            filesystem: 'overlay',
            root: { kind: 'exact', value: '/' },
            options: ['rw'],
            required: true,
            source: 'overlay'
          }
        ],
        materialMappings: [{ prefix: '/', mount: '/' }]
      },
      kernelRelease: 'SIMULATED',
      node: { version: process.versions.node, execPath: process.execPath, execArgv: [...process.execArgv] },
      namespaces: ['mnt', 'pid'],
      vdso: true
    }
  };
  mutateProfile(profile);
  const nativeCatalog = packNativeCatalog(profile.objects);
  while (json(nativeCatalog).length < nativeCatalogFloorBytes)
    nativeCatalog.strings.push(
      'SIMULATED ordinary DATA sizing ' +
        nativeCatalog.strings.length +
        ':' +
        '.'.repeat(Math.min(4000, nativeCatalogFloorBytes - json(nativeCatalog).length))
    );
  delete profile.objects;
  profile.nativeCatalogRef = {
    kind: 'runtime',
    id: 'nativeCatalog',
    bytes: json(nativeCatalog).length,
    sha256: sha(json(nativeCatalog))
  };
  return { profile, nativeCatalog };
}

async function readAuthorityOriginals() {
  const authorityOriginals = [];
  for (const { key, ...ref } of PROGRAM_AUTHORITY_REFS) {
    const path =
        key === 'resultSizing'
          ? 'tests/fixtures/program-result-sizing-r94-v1.txt'
          : 'docs/engineering/authority/' + ref.id + '.md',
      body = await readFile(new URL('../../' + path, import.meta.url));
    if (body.length !== ref.bytes || sha(body) !== ref.sha256)
      throw Error('SIMULATED fixture authority body mismatch');
    authorityOriginals.push({ ref, path, body });
  }
  return authorityOriginals;
}

function simulatedReviewOriginals() {
  // These substantive review operands exercise closure only. They are simulated
  // and never attest an actual implementation, adoption, native image or A.
  return ['review-exact-body', 'adoption', 'semantic-source'].map((id) => {
    const body = Buffer.from('SIMULATED ' + id + '; no actual approval or qualification.');
    return { ref: nativeArtifact('audit', 'SIMULATED-' + id, body), body };
  });
}

function createProof(audit, reviewRefs, authorityRefs) {
  return {
    schema: 'native-proof-descriptions-v2',
    contract: PROGRAM_SOURCE_CONTRACT,
    descriptions: PROGRAM_GUARDS.map((guard) => ({
      guard,
      auditRef: audit,
      sourceRefs: [
        audit,
        ...reviewRefs,
        ...(['G0', 'G12'].includes(guard)
          ? authorityRefs
          : authorityRefs.filter((r) => r.id === 'program-source-guards-rebaseline-v1'))
      ]
    }))
  };
}

function createPlans({ policy, audit, legacyPolicy, nativeObjectCount, domain }) {
  const legacyReserve = nativeObjectCount === 9 ? 65536 : 32768;
  const nativeReserve = domain === 'program' ? 458752 : 196608;
  const outerReserveBytes = legacyPolicy ? legacyReserve : nativeReserve;
  return {
    evidencePolicy: policy,
    schema: 'native-plans-v2',
    domains: ['externalFeed', 'externalCodedRecording'],
    generator: 'massFrames',
    sourceRate: 48000,
    sourceChannels: 2,
    generatorAuditRef: audit,
    outerReserveBytes
  };
}

function writeRuntimeManifest(files, { profile, proof, closure, plans, nativeCatalog, programRequest }) {
  const entries = [];
  for (const [id, value] of Object.entries({
    profile,
    proof,
    closure: compactImplementationCatalog(closure),
    plans,
    nativeCatalog,
    ...(programRequest ? { 'program-request': programRequest } : {})
  })) {
    const b = json(value);
    files.set('/app/workers/restream/native-binding/runtime/' + id + '.json', b);
    entries.push({ id, relativePath: id + '.json', bytes: b.length, sha256: sha(b), dependsOn: [] });
  }
  const manifest = json({
    schema: 'native-runtime-deps-v1',
    entries,
    entrypoints: {
      profile: 'profile',
      proofDescriptions: 'proof',
      verifierClosure: 'closure',
      plans: 'plans',
      nativeCatalog: 'nativeCatalog'
    }
  });
  files.set('/app/workers/restream/native-binding/runtime/manifest.json', manifest);
  return manifest;
}

async function collectSourceFiles(files, execution, closure) {
  const packaging = JSON.parse(
      await readFile(new URL('../../workers/restream/packaging-manifest.json', import.meta.url))
    ),
    sourceMap = new Map(
      closure.files.map((f) => [
        f.path,
        { kind: f.kind, id: f.path, imagePath: '/app/' + f.path, bytes: f.bytes, sha256: f.sha256 }
      ])
    );
  for (const path of producerSourcePaths(execution, packaging)) {
    const b = await readFile(new URL('../../' + path, import.meta.url));
    files.set('/app/' + path, b);
    if (!sourceMap.has(path))
      sourceMap.set(path, {
        ...nativeArtifact(/\.(json|lock)$/.test(path) ? 'runtimeData' : 'implementationCode', path, b),
        imagePath: packaging.includes(path) ? '/app/' + path : null
      });
  }
  return sourceMap;
}

async function createSourceCandidate(files, { execution, closure, profile, manifest, auditRefs }) {
  const { domain } = execution;
  const controllerPath =
      domain === 'program'
        ? 'scripts/event-marker-native-ecs-controller.mjs'
        : 'scripts/event-marker-native-ci-controller.mjs',
    controllerBytes = await readFile(new URL('../../' + controllerPath, import.meta.url));
  const sourceMap = await collectSourceFiles(files, execution, closure);
  const sourceFiles = [...sourceMap.values()],
    candidate = makeNativeCandidate({
      sourceFiles,
      auditRefs,
      profileSHA: sha(json(profile)),
      runtimeManifestSHA: sha(manifest),
      observerClosureSHA: sha(json(compactImplementationCatalog(closure))),
      controller: sourceMap.get(controllerPath),
      environmentClass: domain === 'program' ? 'ecs' : 'ci',
      execution
    });
  return { candidate, sourceFiles, controllerPath, controllerBytes };
}

function prepareSimulatedLaunch({ domain, containerName, taskDefinition, candidate, profile }) {
  const config = json({
      architecture: 'amd64',
      os: 'linux',
      rootfs: { type: 'layers', diff_ids: ['sha256:' + sha(Buffer.from('SIMULATED-layer'))] }
    }),
    imageManifest = json({
      schemaVersion: 2,
      config: { digest: 'sha256:' + sha(config), size: config.length },
      layers: [{ digest: 'sha256:' + sha(Buffer.from('SIMULATED-compressed-layer')), size: 25 }]
    }),
    imageFacts = imageFactsFromEcr({
      manifest: imageManifest,
      config,
      manifestDigest: 'sha256:' + sha(imageManifest),
      reference: 'SIMULATED.invalid/image@sha256:' + sha(imageManifest),
      outerImageEvidenceId: 'image'
    }),
    workload = {
      originalCommand:
        domain === 'program'
          ? ['node', 'scripts/event-marker-program-collector.mjs', '--run-id', 'task6-simulated']
          : ['--signal=TERM', '--kill-after=1s', '360s', 'sh', '-c', NATIVE132_COMMAND],
      containerName,
      allocation: {}
    },
    prepared = prepareEcsNativeLaunch({
      candidate,
      imageFacts,
      workload,
      semanticEnvironment: profile.environment,
      nonce: 'SIMULATED-program',
      deadline: Date.now() + 120000,
      parameters: {
        cluster: 'SIMULATED',
        taskDefinition,
        count: 1,
        overrides: { containerOverrides: [{ name: containerName, command: workload.originalCommand }] }
      }
    }),
    intent = prepared.intent.bytes;
  return { config, imageManifest, imageFacts, prepared, intent };
}

function createDependencyOpener(files, profile) {
  const dependencies = (control) =>
    openNativeBindingDependencies({
      ...control,
      environment: {
        ...profile.environment,
        ...(JSON.parse(JSON.parse(files.get('/run/vrdex-native/context.json')).intent.utf8).transport.kind === 'file'
          ? { VRDEX_NATIVE_BINDING_CONTEXT: '/run/vrdex-native/context.json' }
          : { VRDEX_NATIVE_BINDING_CONTEXT_B64: files.get('/run/vrdex-native/context.json').toString('base64') })
      },
      read: async (path) => {
        if (!files.has(path)) throw Object.assign(Error('SIMULATED missing'), { code: 'ENOENT' });
        const b = Buffer.from(files.get(path));
        b.bindingIdentity = {
          path,
          regular: true,
          symlink: false,
          dev: '85',
          ino: String([...files.keys()].indexOf(path) + 1),
          bytes: b.length,
          nlink: 1,
          mtimeMs: 0,
          ctimeMs: 0,
          eof: true
        };
        return b;
      }
    });
  return dependencies;
}

function createMedia(programRequest) {
  const frames = programRequest?.train.frames ?? 31,
    samples = programRequest?.train.samples ?? frames * 1600,
    units = Math.ceil(samples / 1024) + 1;
  const transport = fakeProgramTransport({ frames, audioUnits: units, keyInterval: 30 }),
    inventory = inventoryProgramTransport(transport.bytes, { byteCap: transport.bytes.length }),
    replay = replayProgramDemux(inventory, {
      fps: 30,
      fileIdentity: { regular: true, seekable: true, nlink: 1, position: 0, bytes: transport.bytes.length }
    }),
    logs = fakeProgramNativeLogs(inventory, { frames, samples });
  return { frames, samples, units, transport, inventory, replay, logs };
}

function captureProcessMaps(objects, mapsVolume, nativeCatalog) {
  const maps = Buffer.from(
      objects
        .flatMap((o, i) =>
          Array.from({ length: mapsVolume ? 5 : 1 }, (_, j) => {
            const digest = sha(Buffer.from('SIMULATED segment ' + i + ':' + j)),
              start = mapsVolume
                ? 0x700000000000 + (i * 5 + j) * 0x100000 + parseInt(digest.slice(0, 5), 16)
                : 4096 + i * 4096;
            return `${start.toString(16)}-${(start + 4096).toString(16)} ${j === 0 ? 'r-xp' : 'r--p'} ${mapsVolume ? digest.slice(8, 16) : '00000000'} 103:01 ${mapsVolume ? parseInt(digest.slice(16, 24), 16) : i + 1} ${o.path}\n`;
          })
        )
        .join('')
    ),
    mapsCapture = captureRawMembers(maps, { producerCap: 1048576, remainingBytes: 196608 }),
    layout = {
      nativeCatalogBytes: json(nativeCatalog).length,
      mapsOriginalBytes: maps.length,
      mapsStoredBytesPerRead: mapsCapture.compressedBytes,
      mapsMemberBytes: mapsCapture.members.map((m) => m.bytes),
      mapsReads: []
    };
  return { maps, mapsCapture, layout };
}

function createObserverIO({ files, objects, children, maps, mapsCapture, layout }) {
  const mountinfo = Buffer.from('1 0 0:85 / / rw - overlay overlay rw\n'),
    stat = (id) => Buffer.from(`${id} (SIMULATED) S ${process.pid} ${id} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 123 0\n`);
  const observerIO = {
    kernel: () => 'SIMULATED',
    realpath: async (path) => path,
    stat: async (path) => {
      const m = /^\/proc\/(\d+)\/fd\/(\d+)$/.exec(path),
        child = m && children.get(Number(m[1]));
      return m?.[2] === '8'
        ? realStat(child.file)
        : { isFile: () => false, nlink: 1, size: 0, dev: 0, ino: 1000 + Number(m?.[2]), mtimeMs: 0, ctimeMs: 0 };
    },
    lstat: async (path) => ({
      isFile: () => true,
      isSymbolicLink: () => false,
      size: files.get(path).length,
      dev: 85,
      ino: objects.findIndex((o) => o.path === path) + 1,
      mtimeMs: 0,
      ctimeMs: 0
    }),
    read: async (path) => {
      if (files.has(path)) return files.get(path);
      if (path === '/proc/self/mountinfo') return mountinfo;
      const m = /^\/proc\/(\d+)\/(.*)$/.exec(path),
        child = m && children.get(Number(m[1]));
      if (!child) throw Object.assign(Error('SIMULATED exited'), { code: 'ENOENT' });
      if (m[2] === 'maps')
        layout.mapsReads.push({ pid: child.pid, bytes: maps.length, storedBytes: mapsCapture.compressedBytes });
      return {
        stat: stat(child.pid),
        maps,
        cmdline: Buffer.from('/usr/bin/ffmpeg\0' + child.args.join('\0') + '\0'),
        environ: Buffer.from('PATH=/usr/bin\0'),
        mountinfo
      }[m[2]];
    },
    readlink: async (path) => {
      if (path.endsWith('/root')) return '/';
      if (path.endsWith('/exe')) return '/usr/bin/ffmpeg';
      if (path.includes('/ns/')) return path.endsWith('mnt') ? 'mnt:[1]' : 'pid:[2]';
      const m = /^\/proc\/(\d+)\/fd\/(\d+)$/.exec(path),
        child = m && children.get(Number(m[1]));
      if (!child) throw Object.assign(Error('SIMULATED missing fd'), { code: 'ENOENT' });
      return m[2] === '8' ? child.file : `pipe:[${1000 + Number(m[2])}]`;
    },
    readdir: async (path) => {
      const id = Number(path.split('/')[2]);
      return children.get(id)?.file ? ['1', '8'] : ['1'];
    }
  };
  return observerIO;
}

const nativeLogPrefix = (role, file) =>
  role === 'encode'
    ? [
        "[info] Input #0, rawvideo, from 'pipe:3':",
        '[info]   Stream #0:0: Video: rawvideo, yuv420p, 854x480, 30 fps, 30 tbr',
        "[info] Input #1, s16le, from 'pipe:4':",
        '[info]   Stream #1:0: Audio: pcm_s16le, 48000 Hz, stereo, s16',
        '[info] Stream mapping:',
        '[info]   Stream #0:0 -> #0:0 (rawvideo (native) -> h264 (libx264))',
        '[info]   Stream #1:0 -> #0:1 (pcm_s16le (native) -> aac (native))',
        '[graph 0 input from stream 0:0 @ 0x1] [verbose] w:854 h:480 pixfmt:yuv420p tb:1/30 fr:30/1 sar:0/1',
        '[graph_1_in_1_0 @ 0x2] [verbose] tb:1/48000 samplefmt:s16 samplerate:48000 chlayout:stereo',
        '[auto_aresample_0 @ 0x3] [verbose] ch:2 chl:stereo fmt:s16 r:48000Hz -> ch:2 chl:stereo fmt:fltp r:48000Hz',
        "[info] Output #0, mpegts, to 'pipe:1':",
        '[info]   Stream #0:0: Video: h264, yuv420p(progressive), 854x480, 30 fps',
        '[info]   Stream #0:1: Audio: aac (LC), 48000 Hz, stereo, fltp'
      ].join('\n') + '\n'
    : [
        `[info] Input #0, mpegts, from '${file}':`,
        '[info]   Duration: 00:00:00.10, start: 0.000000, bitrate: 100 kb/s',
        '[info]   Stream #0:0: Video: h264, yuv420p(progressive), 854x480, 30 fps, 30 tbr',
        '[info]   Stream #0:1: Audio: aac (LC), 48000 Hz, stereo, fltp',
        '[info] Stream mapping:',
        '[info]   Stream #0:0 -> #0:0 (h264 (native) -> rawvideo (native))',
        '[info]   Stream #0:1 -> #1:0 (aac (native) -> pcm_s16le (native))',
        '[graph 0 input from stream 0:0 @ 0x1] [verbose] w:854 h:480 pixfmt:yuv420p tb:1/90000 fr:30/1 sar:0/1',
        '[graph_1_in_0_1 @ 0x2] [verbose] tb:1/48000 samplefmt:fltp samplerate:48000 chlayout:stereo',
        '[Parsed_aresample_0 @ 0x3] [verbose] ch:2 chl:stereo fmt:fltp r:48000Hz -> ch:1 chl:mono fmt:s16 r:48000Hz',
        '[Parsed_crop_0 @ 0x4] [verbose] w:854 h:480 sar:0/1 -> w:84 h:28 sar:0/1',
        '[Parsed_scale_1 @ 0x5] [verbose] w:84 h:28 fmt:yuv420p sar:0/1 -> w:2 h:1 fmt:yuv444p sar:0/1 flags:0x10',
        '[auto_scale_0 @ 0x6] [verbose] w:2 h:1 fmt:yuv444p sar:0/1 -> w:2 h:1 fmt:rgb24 sar:0/1 flags:0x0',
        '[Parsed_settb_3 @ 0x7] [verbose] tb:1/90000 -> tb:1/90000',
        '[Parsed_asettb_2 @ 0x8] [verbose] tb:1/48000 -> tb:1/48000',
        "[info] Output #0, rawvideo, to 'pipe:3':",
        '[info]   Stream #0:0: Video: rawvideo, rgb24, 2x1, 30 fps',
        "[info] Output #1, s16le, to 'pipe:4':",
        '[info]   Stream #1:0: Audio: pcm_s16le, 48000 Hz, mono, s16'
      ].join('\n') + '\n';
const probeTicksPerSecond = 90000;
function createStreamInfo() {
  const timeBase = '1/' + probeTicksPerSecond;
  const video = {
    index: 0,
    codec_type: 'video',
    codec_name: 'h264',
    width: 854,
    height: 480,
    r_frame_rate: '30/1',
    pix_fmt: 'yuv420p',
    time_base: timeBase
  };
  const audio = {
    index: 1,
    codec_type: 'audio',
    codec_name: 'aac',
    channels: 2,
    sample_rate: '48000',
    time_base: timeBase
  };
  return { format: { format_name: 'mpegts' }, streams: [video, audio] };
}

function probePacket(p) {
  return {
    stream_index: p.stream,
    pts: p.pts,
    dts: p.dts,
    pts_time: (p.pts / probeTicksPerSecond).toFixed(6),
    dts_time: (p.dts / probeTicksPerSecond).toFixed(6),
    size: String(p.bytes),
    flags: p.flags,
    ...(p.sideData.length ? { side_data_list: p.sideData } : {})
  };
}

function connectEncoderInputs(child, onDrained) {
  const inputs = [3, 4];
  let remaining = inputs.length;
  for (const fd of inputs) {
    const sink = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      }
    });
    child.stdio[fd] = sink;
    sink.once('finish', () => {
      if (--remaining === 0) onDrained();
    });
  }
}

function runSimulatedCodec(child, finish, media, mutateLogs) {
  const { args } = child;
  const { frames, units, transport, logs } = media;
  const role = args.includes('mpegts') ? 'encode' : 'decode';
  if (role === 'decode') child.file = args[args.indexOf('-i') + 1];
  const data = {
    prefix: Buffer.from(nativeLogPrefix(role, child.file)),
    stderr: logs[role === 'encode' ? 'encoder' : 'decoder'],
    progress: logs.progress,
    rgb: Buffer.alloc(frames * 6),
    pcm: Buffer.alloc(units * 1024 * 2),
    video: Buffer.from(
      Array.from(
        { length: frames },
        (_, i) => `frame:${i} pts:${1920 + 3000 * i} pts_time:0\nlavfi.signalstats.YAVG=0\n`
      ).join('')
    ),
    audio: Buffer.from(
      Array.from(
        { length: units },
        (_, i) => `frame:${i} pts:${1024 * i} pts_time:0\nlavfi.astats.Overall.Number_of_samples=1024\n`
      ).join('')
    )
  };
  mutateLogs(data, role);
  const emit = () => {
    child.stderr.write(data.prefix);
    setTimeout(() => {
      if (role === 'encode') child.stdout.end(transport.bytes);
      else
        for (const [fd, k] of [
          [3, 'rgb'],
          [4, 'pcm'],
          [5, 'video'],
          [6, 'audio']
        ])
          child.stdio[fd].end(data[k]);
      child.stderr.end(data.stderr);
      child.stdio[role === 'encode' ? 5 : 7].end(data.progress);
      setTimeout(finish, 5);
    }, 10);
  };
  if (role === 'encode') connectEncoderInputs(child, emit);
  else setImmediate(emit);
  return child;
}

function createSimulatedSpawn({ children, commands, media, info, mutateLogs }) {
  const { samples, replay } = media;
  return (command, args, options) => {
    const child = new EventEmitter();
    child.pid = 400 + commands.length;
    child.args = args;
    child.stdio = options.stdio.map((m) => (m === 'pipe' ? new PassThrough() : null));
    child.stdout = child.stdio[1];
    child.stderr = child.stdio[2];
    commands.push({ command, args });
    children.set(child.pid, child);
    const finish = () =>
      setImmediate(() => {
        child.emit('close', 0, null);
        children.delete(child.pid);
      });
    if (args.some((a) => a.startsWith('anoisesrc='))) {
      setImmediate(() => {
        child.stdout.end(Buffer.alloc(samples * 2));
        child.stderr.end();
        finish();
      });
      return child;
    }
    if (command === 'ffprobe') {
      setImmediate(() => {
        const result = args.includes('-show_packets') ? { packets: replay.packets.map(probePacket) } : info;
        child.stdout.end(json(result));
        child.stderr.end();
        finish();
      });
      return child;
    }
    return runSimulatedCodec(child, finish, media, mutateLogs);
  };
}

function launchSettings(options, programRequest) {
  const {
    domain = 'program',
    invocationId = programRequest?.invocationId ?? 'simulated',
    containerName = 'SIMULATED',
    taskDefinition = 'SIMULATED:1'
  } = options;
  return { domain, invocationId, containerName, taskDefinition };
}

export async function simulatedProgramRuntime(options = {}) {
  const {
    mutateProfile = () => {},
    mutateLogs = () => {},
    mutateIO = () => {},
    nativeObjectCount = 9,
    mapsVolume = false,
    nativeCatalogFloorBytes = 0,
    legacyPolicy = false,
    programRequest = null
  } = options;
  const launch = launchSettings(options, programRequest);
  const { domain, invocationId } = launch;
  const files = new Map(),
    audit = { kind: 'audit', id: 'SIMULATED-APPROVAL-ONLY', bytes: 1, sha256: sha(Buffer.from('S')) };
  const objects = createNativeObjects(files, audit, nativeObjectCount);
  const policy = legacyPolicy ? LEGACY_POLICY.id : NATIVE_POLICY.id;
  const execution = createExecution(domain, policy, invocationId);
  const { profile, nativeCatalog } = createNativeProfile({
    policy,
    audit,
    objects,
    mutateProfile,
    nativeCatalogFloorBytes
  });
  const closure = await collectImplementationCatalog({
    roots: IMPLEMENTATION_ROOTS,
    approvedBuiltins: PROGRAM_BUILTINS,
    sourceAuditRef: audit,
    read: async (path) => {
      const b = await readFile(new URL('../../' + path, import.meta.url));
      files.set('/app/' + path, b);
      return b;
    }
  });
  const authorityOriginals = await readAuthorityOriginals();
  const reviewOriginals = simulatedReviewOriginals();
  const reviewRefs = reviewOriginals.map((x) => x.ref);
  const authorityRefs = authorityOriginals.map((x) => x.ref);
  const proof = createProof(audit, reviewRefs, authorityRefs);
  const plans = createPlans({ policy, audit, legacyPolicy, nativeObjectCount, domain });
  const manifest = writeRuntimeManifest(files, { profile, proof, closure, plans, nativeCatalog, programRequest });
  const { candidate, sourceFiles, controllerPath, controllerBytes } = await createSourceCandidate(files, {
    execution,
    closure,
    profile,
    manifest,
    auditRefs: [audit, ...authorityRefs, ...reviewRefs]
  });
  const { config, imageManifest, imageFacts, prepared, intent } = prepareSimulatedLaunch({
    ...launch,
    candidate,
    profile
  });
  files.set('/run/vrdex-native/context.json', prepared.context.bytes);
  const dependencies = createDependencyOpener(files, profile);
  const media = createMedia(programRequest);
  const { frames, samples, units, transport, inventory, replay } = media;
  const children = new Map(),
    commands = [];
  const { maps, mapsCapture, layout } = captureProcessMaps(objects, mapsVolume, nativeCatalog);
  const observerIO = createObserverIO({ files, objects, children, maps, mapsCapture, layout });
  mutateIO(observerIO, { files, children });
  const info = createStreamInfo();
  const spawn = createSimulatedSpawn({ children, commands, media, info, mutateLogs });
  const owner = await createQualificationOwner({ scan: async () => [], signal: () => {}, spawn });
  const outerOriginals = new Map([
    ['K', candidate.bytes],
    ['I', intent],
    ['C', prepared.context.bytes],
    ['Q', prepared.launch.bytes],
    ['image', json(imageFacts)],
    ['image-config', config],
    ['image-manifest', imageManifest],
    [audit.id, Buffer.from('S')],
    ...authorityOriginals.flatMap((x) => [
      [x.ref.id, x.body],
      [x.path, x.body]
    ]),
    ...reviewOriginals.map((x) => [x.ref.id, x.body]),
    [controllerPath, controllerBytes],
    ...sourceFiles.map((f) => [f.id, files.get('/app/' + f.id)])
  ]);
  return {
    dependencies,
    observerIO,
    resolveImplementation: async (path) => files.get(path),
    owner,
    files,
    profile,
    proof,
    closure,
    plans,
    intent,
    commands,
    transport,
    inventory,
    replay,
    info,
    frames,
    samples,
    units,
    outerOriginals,
    candidate,
    imageFacts,
    prepared,
    audit,
    layout
  };
}
