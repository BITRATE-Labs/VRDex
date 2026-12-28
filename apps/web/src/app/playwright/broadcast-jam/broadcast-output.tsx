import { Button } from "@/components/ui/button";
import { PersonLookup } from "./person-lookup";
import styles from "./preview.module.css";
import { type BroadcastPreview } from "./use-broadcast-preview";

function AutoSwitchButton({ preview }: { preview: BroadcastPreview }) {
  const {
    phase,
    onAir,
    hasPreviousSource,
    automatic,
    setAutomatic,
    slate,
    setSlate,
    switching,
    requestChange,
  } = preview;
  return (
    <Button
      variant="ghost"
      disabled={phase !== "live" || Boolean(switching)}
      onClick={() =>
        requestChange({
          title: automatic ? `Hold ${slate ? "the opening screen" : onAir}?` : "Return to automatic switching?",
          message: automatic
            ? "Keep the current source on air and pause automatic switching."
            : "Resume following the event lineup.",
          label: automatic ? "Hold current" : "Return to auto",
          apply: () => {
            setAutomatic(!automatic);
            if (!automatic && hasPreviousSource) setSlate(false);
          },
        })
      }
    >
      {automatic ? "Hold current" : "Return to auto"}
    </Button>
  );
}

function BroadcastActions({ preview }: { preview: BroadcastPreview }) {
  const {
    phase,
    setSwitchMessage,
    nextSource,
    onAir,
    hasPreviousSource,
    setAutomatic,
    slate,
    setSlate,
    switching,
    active,
    requestChange,
    requestTake,
    cancelSwitch,
  } = preview;
  return (
    <div className={styles.quickActions}>
      <Button
        variant="primary"
        disabled={phase !== "live" || !nextSource || Boolean(switching)}
        onClick={() => requestTake(nextSource, true)}
      >
        {nextSource ? `Next DJ: ${nextSource.name}` : "End of lineup"}
      </Button>
      <Button
        disabled={phase !== "live" || slate}
        onClick={() =>
          requestChange({
            title: "Hold on the event slate?",
            message: "Show the event slate and pause automatic switching.",
            label: "Hold slate",
            apply: () => {
              cancelSwitch();
              setSlate(true);
              setAutomatic(false);
              setSwitchMessage("");
            },
          })
        }
      >
        Hold slate
      </Button>
      {slate && active && hasPreviousSource && (
        <Button
          disabled={phase !== "live" || Boolean(switching)}
          onClick={() =>
            requestChange({
              title: `Resume ${onAir}?`,
              message: "Replace the event slate with this source. Automatic switching stays paused.",
              label: `Resume ${onAir}`,
              apply: () => {
                setSlate(false);
                setAutomatic(false);
              },
            })
          }
        >
          Resume {onAir}
        </Button>
      )}
      <AutoSwitchButton preview={preview} />
    </div>
  );
}

function QuickSwitch({ preview }: { preview: BroadcastPreview }) {
  const {
    quickUrl,
    setQuickUrl,
    quickSource,
    setQuickSource,
    checkingKey,
    setSwitchMessage,
    switching,
    cancelSourceCheck,
    switchLink,
    choosePerson,
  } = preview;
  return (
    <section className={styles.quickSwitchGroup} aria-label="Quick switch">
      <h3>Quick switch</h3>
      <PersonLookup
        onReset={() => {
          if (quickSource?.status === "checking") cancelSourceCheck();
          setQuickSource(null);
          setSwitchMessage("");
        }}
        disabled={Boolean(switching) || Boolean(checkingKey)}
        onSelect={choosePerson}
      />
      <form
        className={styles.quickSwitch}
        onSubmit={(e) => {
          e.preventDefault();
          switchLink();
        }}
      >
        <label htmlFor="quick-video-url">Or paste a link</label>
        <div>
          <input
            id="quick-video-url"
            type="url"
            required
            placeholder="DJ stream or video link"
            value={quickUrl}
            onChange={(e) => {
              if (quickSource?.status === "checking") cancelSourceCheck();
              setQuickUrl(e.target.value);
              setQuickSource(null);
              setSwitchMessage("");
            }}
          />
          <Button type="submit" disabled={Boolean(switching) || Boolean(checkingKey)}>
            {quickSource?.status === "checking" ? "Checking…" : "Check source"}
          </Button>
        </div>
      </form>
    </section>
  );
}

function QuickPreview({ preview }: { preview: BroadcastPreview }) {
  const {
    phase,
    quickSource,
    setQuickSource,
    checkingKey,
    onAir,
    slate,
    switching,
    requestTake,
    cancelSourceCheck,
    switchLink,
  } = preview;
  if (!quickSource) return null;
  return (
    <section
      className={styles.quickPreview}
      aria-label="Quick switch preview"
      aria-busy={quickSource.status === "checking"}
    >
      <div className={styles.previewImage}>
        {quickSource.status === "ready"
          ? quickSource.name
          : quickSource.status === "checking"
            ? "Checking source…"
            : "Couldn’t play this source"}
      </div>
      <div className={styles.quickPreviewInfo}>
        <div className={styles.sectionHead}>
          <h3>{quickSource.provider}</h3>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (quickSource.status === "checking") cancelSourceCheck();
              setQuickSource(null);
            }}
          >
            Close
          </Button>
        </div>
        <p role="status" className={quickSource.status === "ready" ? styles.connection : styles.muted}>
          {quickSource.status === "ready"
            ? "Live"
            : quickSource.status === "checking"
              ? "Checking availability"
              : "Check failed"}
        </p>
        <p className={styles.inputUrl}>{quickSource.url}</p>
        {quickSource.status === "ready" && (
          <Button
            variant="primary"
            disabled={phase !== "live" || Boolean(switching) || (!slate && quickSource.name === onAir)}
            onClick={() => requestTake(quickSource)}
          >
            Put on air
          </Button>
        )}
        {quickSource.status === "failed" && (
          <Button disabled={Boolean(checkingKey)} onClick={switchLink}>
            Try again
          </Button>
        )}
      </div>
    </section>
  );
}

function OutputScreen({ preview }: { preview: BroadcastPreview }) {
  const { phase, onAir, slate, active } = preview;
  return (
    <div className={styles.screen} data-live={phase === "live"}>
      <div className={styles.frame}>
        <span className={styles.frameCorner}>AFTERGLOW / HARBOR SESSIONS</span>
        <div>
          <div className={styles.orbit} />
          <h3>
            {phase === "reconnecting" ? "Connection interrupted" : slate || !active ? "Starting soon" : onAir}
          </h3>
          <p>
            {phase === "reconnecting"
              ? "Last confirmed: " + (slate ? "Event slate" : onAir)
              : slate || !active
                ? "Afterglow Harbor Sessions"
                : null}
          </p>
        </div>
        <span className={styles.frameBottom}>AFTERGLOW</span>
      </div>
    </div>
  );
}

export function BroadcastOutput({ preview }: { preview: BroadcastPreview }) {
  const { phase, switchMessage, nextSource, onAir, automatic, slate, switching, destination, active } = preview;
  return (
    <section aria-label="Broadcast output" className={styles.output}>
      <div className={styles.sectionHead}>
        <h2>{active ? "Broadcast output" : "Output preview"}</h2>
        <span>{active ? destination : "Not broadcasting"}</span>
      </div>

      <OutputScreen preview={preview} />

      <div className={styles.outputSummary} aria-live="polite">
        <div>
          <span className={styles.label}>{active ? "On air" : "On start"}</span>
          <strong>{phase === "reconnecting" ? "Unknown" : slate || !active ? "Event slate" : onAir}</strong>
        </div>
        <div>
          <span className={styles.label}>Lineup</span>
          <strong>{automatic ? "Automatic" : "Manual"}</strong>
        </div>
        <div>
          <span className={styles.label}>Next DJ</span>
          <strong>{nextSource?.name ?? "End of lineup"}</strong>
        </div>
      </div>

      <BroadcastActions preview={preview} />

      <QuickSwitch preview={preview} />

      <QuickPreview preview={preview} />

      <p role="status" className={styles.switchStatus}>
        {switching ? `Preparing ${switching}. Current output stays on air.` : switchMessage}
      </p>
    </section>
  );
}
