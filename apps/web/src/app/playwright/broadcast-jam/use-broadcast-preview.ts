import { useEffect, useRef, useState } from "react";
import { previewVideoLink } from "./video-link";
import { type BroadcastConnection } from "./destination-setup";

type Phase = "ready" | "starting" | "live" | "reconnecting" | "stopped";
type Source = ReturnType<typeof previewVideoLink> & {
  name: string;
  time: string;
  status: "checking" | "ready" | "failed";
};
type StreamChange = {
  title: string;
  message: string;
  label: string;
  apply: () => void;
  url?: string;
  destructive?: boolean;
};
const initialSources: Source[] = [
  { key: "aurora", name: "Aurora", title: "Aurora", time: "Now", provider: "VRCDN", status: "ready", url: "" },
  { key: "nova", name: "Nova", title: "Nova", time: "Next", provider: "Twitch", status: "ready", url: "" },
  { key: "orion", name: "Orion", title: "Orion", time: "Later", provider: "VRCDN", status: "ready", url: "" },
];

export function useBroadcastPreview() {
  const [phase, setPhase] = useState<Phase>("ready");
  const [sources, setSources] = useState(initialSources);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = sources.find((source) => source.key === selectedKey);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (selectedKey) previewHeading.current?.focus();
    else previewTrigger.current?.focus();
  }, [selectedKey]);
  const [adding, setAdding] = useState(false);
  const [inputName, setInputName] = useState("");
  const [inputUrl, setInputUrl] = useState("");
  const [inputError, setInputError] = useState("");
  const [quickUrl, setQuickUrl] = useState("");
  const [quickSource, setQuickSource] = useState<Source | null>(null);
  const [checkingKey, setCheckingKey] = useState<string | null>(null);
  const [failSourceCheck, setFailSourceCheck] = useState(false);
  const checkTimer = useRef<number | undefined>(undefined);
  const [switchMessage, setSwitchMessage] = useState("");
  const [lineupPosition, setLineupPosition] = useState(-1);
  const nextSource = initialSources[lineupPosition + 1];
  const switchTimer = useRef<number | undefined>(undefined);
  const [onAir, setOnAir] = useState("Aurora");
  const [hasPreviousSource, setHasPreviousSource] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [slate, setSlate] = useState(false);
  const [pendingChange, setPendingChange] = useState<StreamChange | null>(null);
  const changeDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (pendingChange) changeDialog.current?.showModal();
    else changeDialog.current?.close();
  }, [pendingChange]);
  const [switching, setSwitching] = useState<string | null>(null);
  const [connection, setConnection] = useState<BroadcastConnection | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const destination = connection?.label ?? "World stream";
  const [quality, setQuality] = useState({ resolution: "1080p", frameRate: "30" });
  const [activeQuality, setActiveQuality] = useState(quality);
  const active = phase === "live" || phase === "reconnecting";
  useEffect(
    () => () => {
      window.clearTimeout(switchTimer.current);
      window.clearTimeout(checkTimer.current);
    },
    [],
  );
  function requestChange(change: StreamChange) {
    if (checkingKey) cancelSourceCheck();
    if (active) setPendingChange(change);
    else change.apply();
  }
  function previewState(label: string, apply: () => void) {
    requestChange({
      title: `Change preview to ${label}?`,
      message: "This changes the simulated broadcast state.",
      label: "Change preview",
      apply,
    });
  }
  function requestTake(source: Source | undefined, preserveMode = false) {
    if (!source) return;
    requestChange({
      title: `Switch to ${source.name}?`,
      message: `This puts ${source.name} on air. ${preserveMode ? (automatic ? "Automatic switching stays on." : "Automatic switching stays paused.") : "Automatic switching will pause."}`,
      label: `Switch to ${source.name}`,
      url: source.url || undefined,
      apply: () => take(source, preserveMode),
    });
  }
  function cancelSwitch() {
    window.clearTimeout(switchTimer.current);
    switchTimer.current = undefined;
    setSwitching(null);
  }
  function start() {
    if (!connection) return;
    setLineupPosition(-1);
    setHasPreviousSource(false);
    setActiveQuality(quality);
    setSlate(true);
    setAutomatic(true);
    setPhase("starting");
    window.setTimeout(() => setPhase("live"), 1100);
  }
  function take(source: Source | undefined, preserveMode: boolean) {
    if (!source || phase !== "live" || switchTimer.current !== undefined) return;
    if (source.status !== "ready") {
      setSwitchMessage(`${source.name} is not ready. The current output stays on air.`);
      return;
    }
    setSwitchMessage("");
    setSwitching(source.name);
    switchTimer.current = window.setTimeout(() => {
      switchTimer.current = undefined;
      setOnAir(source.name);
      setHasPreviousSource(true);
      setSlate(false);
      if (!preserveMode) setAutomatic(false);
      setSwitching(null);
      const position = initialSources.findIndex((row) => row.key === source.key);
      if (position >= 0) setLineupPosition(position);
    }, 900);
  }
  function checkSource(source: Source, previewAfter = false) {
    if (checkTimer.current !== undefined) return;
    setCheckingKey(source.key);
    if (previewAfter) setQuickSource({ ...source, status: "checking" });
    setSources((rows) => rows.map((row) => (row.key === source.key ? { ...row, status: "checking" } : row)));
    // shortcut: readiness is simulated here; replace with decoded-media checks when integrating the worker.
    checkTimer.current = window.setTimeout(() => {
      checkTimer.current = undefined;
      setCheckingKey(null);
      const checked: Source = { ...source, status: failSourceCheck ? "failed" : "ready" };
      setSources((rows) =>
        rows.map((row) => (row.key === source.key ? { ...row, status: checked.status } : row)),
      );
      if (previewAfter) {
        setQuickSource(checked);
        if (failSourceCheck) setSwitchMessage("Couldn’t play this source. Check the link and try again.");
      }
    }, 900);
  }
  function cancelSourceCheck() {
    window.clearTimeout(checkTimer.current);
    checkTimer.current = undefined;
    setCheckingKey(null);
    setSources((rows) => rows.map((row) => (row.status === "checking" ? { ...row, status: "failed" } : row)));
    setQuickSource((source) => (source?.status === "checking" ? null : source));
  }
  function retrySource(source: Source, value: string) {
    try {
      const input = previewVideoLink(value);
      setInputError("");
      setSources((rows) =>
        rows.map((row) =>
          row.key === source.key ? { ...row, url: input.url, provider: input.provider } : row,
        ),
      );
      checkSource({ ...source, url: input.url, provider: input.provider });
    } catch {
      setInputError("Use a YouTube, Twitch, VRCDN or direct video link.");
    }
  }
  function stop() {
    cancelSwitch();
    cancelSourceCheck();
    setPendingChange(null);
    setPhase("stopped");
    setAutomatic(true);
    setSlate(false);
    setHasPreviousSource(false);
    setLineupPosition(-1);
    setSwitchMessage("");
  }
  function switchLink() {
    try {
      const input = previewVideoLink(quickUrl);
      const saved = sources.find((source) => source.key === input.key || source.url === input.url);
      setSwitchMessage("");
      checkSource(
        {
          ...input,
          key: saved?.key ?? input.key,
          name: saved?.name ?? input.title,
          time: saved?.time ?? "Temporary",
          status: "checking",
        },
        true,
      );
    } catch {
      setSwitchMessage("Use a YouTube, Twitch, VRCDN or direct video link.");
    }
  }
  function choosePerson(name: string, url: string) {
    const input = previewVideoLink(url);
    setQuickUrl(url);
    setSwitchMessage("");
    checkSource({ ...input, name, time: "Temporary", status: "checking" }, true);
  }
  function addInput() {
    if (!inputName.trim()) {
      setInputError("Enter a name for this input.");
      return;
    }
    try {
      const input = previewVideoLink(inputUrl);
      const key = input.key;
      if (sources.some((source) => source.key === key)) {
        setInputError("That input has already been added.");
        return;
      }
      const source: Source = { ...input, key, name: inputName.trim(), time: "Custom", status: "checking" };
      setSources([...sources, source]);
      checkSource(source);
      setSelectedKey(key);
      setInputName("");
      setInputUrl("");
      setInputError("");
      setAdding(false);
    } catch {
      setInputError("Use a YouTube, Twitch, VRCDN or direct video link.");
    }
  }
  return {
    phase,
    setPhase,
    sources,
    selectedKey,
    setSelectedKey,
    selected,
    previewHeading,
    previewTrigger,
    adding,
    setAdding,
    inputName,
    setInputName,
    inputUrl,
    setInputUrl,
    inputError,
    setInputError,
    quickUrl,
    setQuickUrl,
    quickSource,
    setQuickSource,
    checkingKey,
    failSourceCheck,
    setFailSourceCheck,
    switchMessage,
    setSwitchMessage,
    setLineupPosition,
    nextSource,
    onAir,
    setOnAir,
    hasPreviousSource,
    setHasPreviousSource,
    automatic,
    setAutomatic,
    slate,
    setSlate,
    pendingChange,
    setPendingChange,
    changeDialog,
    switching,
    connection,
    setConnection,
    setupOpen,
    setSetupOpen,
    destination,
    quality,
    setQuality,
    activeQuality,
    setActiveQuality,
    active,
    requestChange,
    previewState,
    requestTake,
    cancelSwitch,
    start,
    cancelSourceCheck,
    retrySource,
    stop,
    switchLink,
    choosePerson,
    addInput,
  };
}

export type BroadcastPreview = ReturnType<typeof useBroadcastPreview>;
