"use client";

import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { ArrowUpRight, Radio } from "lucide-react";
import { CopyValueRow } from "@/components/ui/copy-value-row";
import { PageContainer, PageActions, PageShell } from "@/components/ui/page-shell";
import { BroadcastSetup } from "./setup-wizard";
import { demoConnection } from "./destination-setup";
import styles from "./preview.module.css";
import { BroadcastOutput } from "./broadcast-output";
import { VideoSources } from "./video-sources";
import { useBroadcastPreview, type BroadcastPreview } from "./use-broadcast-preview";

function BroadcastHeader({ preview, showTools }: { preview: BroadcastPreview; showTools: boolean }) {
  const { phase, setPhase, destination, active, requestChange, stop } = preview;
  return (
    <>
      <header className={styles.header}>
        <div>
          <p className={styles.context}>Afterglow Harbor Sessions</p>
          <h1>Broadcast</h1>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.state} data-active={active}>
            {phase === "live"
              ? "● Live"
              : phase === "reconnecting"
                ? "◌ Reconnecting"
                : phase === "starting"
                  ? "◌ Starting"
                  : "○ Offline"}
          </span>
          {active && (
            <Button
              variant="secondary"
              onClick={() =>
                requestChange({
                  title: "Stop this broadcast?",
                  message: `The output to ${destination} will stop.`,
                  label: "Stop broadcast",
                  destructive: true,
                  apply: stop,
                })
              }
            >
              Stop broadcast
            </Button>
          )}
        </div>
      </header>
      {phase === "reconnecting" && (
        <div className={styles.warning} role="status">
          <div>
            <strong>Output connection lost</strong>
            <p>Reconnecting. What viewers can see is unknown.</p>
          </div>
          {showTools && (
            <Button
              variant="secondary"
              onClick={() =>
                requestChange({
                  title: "Simulate recovery?",
                  message: "The preview will return to its live state.",
                  label: "Simulate recovery",
                  apply: () => setPhase("live"),
                })
              }
            >
              Simulate recovery
            </Button>
          )}
        </div>
      )}
    </>
  );
}

function DestinationStatus({ preview }: { preview: BroadcastPreview }) {
  const { connection, phase, destination, active, setSetupOpen } = preview;
  if (!connection) return null;
  return (
    <div className={styles.destination}>
      <div>
        <strong>{destination}</strong>
        <span
          className={
            phase !== "reconnecting" && (connection.tested || active) ? styles.connection : styles.muted
          }
        >
          {phase === "reconnecting"
            ? "Unknown"
            : active
              ? "Connected"
              : connection.tested
                ? "Ready"
                : "Not tested"}
        </span>
      </div>
      {!active && phase !== "starting" && (
        <Button size="sm" variant="ghost" aria-label="Edit connection" onClick={() => setSetupOpen(true)}>
          Edit
        </Button>
      )}
    </div>
  );
}

function DestinationPanel({ preview }: { preview: BroadcastPreview }) {
  const { phase, connection, setSetupOpen, active, start } = preview;
  return (
    <aside className={connection ? styles.side : styles.setupAside} aria-label="Broadcast setup">
      {connection && (
        <h2>
          {active
            ? "Destination"
            : phase === "stopped"
              ? "Broadcast stopped"
              : connection.tested
                ? "Ready to broadcast"
                : "Broadcast setup"}
        </h2>
      )}
      {!connection ? (
        <button className={styles.setupCta} onClick={() => setSetupOpen(true)}>
          <Radio aria-hidden="true" className={styles.setupCtaIcon} />
          <span>Set up broadcast</span>
          <ArrowUpRight aria-hidden="true" className={styles.setupCtaArrow} />
        </button>
      ) : (
        <>
          <DestinationStatus preview={preview} />

          {!active && (
            <>
              <div className={styles.check}>
                <span>✓</span>
                <div>
                  Event slate available<small>Shown until the first DJ starts</small>
                </div>
              </div>
              <div className={styles.check}>
                <span>✓</span>
                <div>
                  Automatic lineup<small>Follows the event schedule</small>
                </div>
              </div>
              <Button
                variant="primary"
                className={styles.start}
                disabled={phase === "starting"}
                onClick={start}
              >
                {phase === "starting" ? "Starting broadcast…" : "Start broadcast"}
              </Button>
            </>
          )}
          <section className={styles.worldLinks} aria-label="World player URLs">
            <div className={styles.sectionHead}>
              <h3>World player URLs</h3>
            </div>
            <div>
              {connection.playback.map((link) => (
                <CopyValueRow key={link.label} label={link.label} value={link.url} />
              ))}
            </div>
          </section>
        </>
      )}
      {connection && <QualitySettings preview={preview} />}
    </aside>
  );
}

function QualitySettings({ preview }: { preview: BroadcastPreview }) {
  const { quality, setQuality, activeQuality, active } = preview;
  return (
    <details className={styles.details}>
      <summary>
        Stream quality{" "}
        <span>
          {(active ? activeQuality : quality).resolution} · {(active ? activeQuality : quality).frameRate} fps
        </span>
      </summary>
      <div className={styles.settings}>
        {active && (
          <p>
            On air: {activeQuality.resolution} · {activeQuality.frameRate} fps
          </p>
        )}
        <label>
          Resolution
          <select
            value={quality.resolution}
            onChange={(e) => setQuality({ ...quality, resolution: e.target.value })}
          >
            <option>480p</option>
            <option>720p</option>
            <option>1080p</option>
          </select>
        </label>
        <label>
          Frame rate
          <select
            value={quality.frameRate}
            onChange={(e) => setQuality({ ...quality, frameRate: e.target.value })}
          >
            <option value="30">30 fps</option>
            <option value="60">60 fps</option>
          </select>
        </label>
        <p>Changes apply on the next start.</p>
      </div>
    </details>
  );
}

function PreviewTools({ preview }: { preview: BroadcastPreview }) {
  const {
    setPhase,
    checkingKey,
    failSourceCheck,
    setFailSourceCheck,
    setSwitchMessage,
    setLineupPosition,
    setOnAir,
    setHasPreviousSource,
    setAutomatic,
    setSlate,
    connection,
    setConnection,
    quality,
    setActiveQuality,
    previewState,
    cancelSwitch,
  } = preview;
  return (
    <footer className={styles.scenarios}>
      <span>Preview states</span>
      <label>
        <input
          type="checkbox"
          checked={failSourceCheck}
          disabled={Boolean(checkingKey)}
          onChange={(e) => setFailSourceCheck(e.target.checked)}
        />{" "}
        Fail source check
      </label>
      <Button
        onClick={() =>
          previewState("Needs setup", () => {
            cancelSwitch();
            setConnection(null);
            setPhase("ready");
          })
        }
      >
        Needs setup
      </Button>
      <Button
        onClick={() =>
          previewState("Configured", () => {
            cancelSwitch();
            setConnection(demoConnection);
            setPhase("ready");
          })
        }
      >
        Configured
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          previewState("Before start", () => {
            cancelSwitch();
            setLineupPosition(-1);
            setSwitchMessage("");
            setPhase("ready");
            setSlate(false);
            setAutomatic(true);
          })
        }
      >
        Before start
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          previewState("Live", () => {
            if (!connection) setConnection(demoConnection);
            cancelSwitch();
            setLineupPosition(0);
            setOnAir("Aurora");
            setHasPreviousSource(true);
            setActiveQuality(quality);
            setPhase("live");
            setSlate(false);
          })
        }
      >
        Live
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          previewState("Connection lost", () => {
            if (!connection) setConnection(demoConnection);
            setActiveQuality(quality);
            setPhase("reconnecting");
          })
        }
      >
        Connection lost
      </Button>
    </footer>
  );
}

function ChangeDialog({ preview }: { preview: BroadcastPreview }) {
  const { pendingChange, setPendingChange, changeDialog } = preview;
  return (
    <dialog
      ref={changeDialog}
      onCancel={() => setPendingChange(null)}
      aria-labelledby="change-title"
      aria-describedby="change-description"
      className={styles.dialog}
    >
      <h2 id="change-title">{pendingChange?.title}</h2>
      <p id="change-description">{pendingChange?.message}</p>
      {pendingChange?.url && <p className={styles.inputUrl}>{pendingChange.url}</p>}
      <div>
        <Button autoFocus onClick={() => setPendingChange(null)}>
          Cancel
        </Button>
        <Button
          variant={pendingChange?.destructive ? "danger" : "primary"}
          onClick={() => {
            const change = pendingChange;
            setPendingChange(null);
            change?.apply();
          }}
        >
          {pendingChange?.label}
        </Button>
      </div>
    </dialog>
  );
}

export function BroadcastJam({ showTools = false }: { showTools?: boolean }) {
  const preview = useBroadcastPreview();
  const {
    phase,
    setPhase,
    connection,
    setConnection,
    setupOpen,
    setSetupOpen,
    quality,
    activeQuality,
    active,
  } = preview;
  if (setupOpen)
    return (
      <BroadcastSetup
        showTools={showTools}
        connection={connection}
        onCancel={() => setSetupOpen(false)}
        onComplete={(value) => {
          setConnection(value);
          setPhase("ready");
          setSetupOpen(false);
        }}
      />
    );
  return (
    <PageShell className={styles.shell}>
      <PageContainer max="5xl">
        <PageActions>
          <Link className={buttonVariants({ variant: "secondary" })} href="/account/events">
            My events
          </Link>
        </PageActions>

        <BroadcastHeader preview={preview} showTools={showTools} />

        <div className={styles.workspace}>
          <BroadcastOutput preview={preview} />

          <DestinationPanel preview={preview} />
        </div>

        <VideoSources preview={preview} />

        <details className={styles.diagnostics}>
          <summary>Technical details</summary>
          <div className={styles.technical}>
            <span>Worker: {active ? "Running" : "Stopped"}</span>
            <span>Output: {phase === "reconnecting" ? "Unknown" : active ? "Confirmed" : "Inactive"}</span>
            <span>
              {active ? "Active quality" : "Next start"}: {(active ? activeQuality : quality).resolution} ·{" "}
              {(active ? activeQuality : quality).frameRate} fps · 320 kbps
            </span>
          </div>
        </details>

        {showTools && <PreviewTools preview={preview} />}

        <ChangeDialog preview={preview} />
      </PageContainer>
    </PageShell>
  );
}
