import { Button } from "@/components/ui/button";
import styles from "./preview.module.css";
import { type BroadcastPreview } from "./use-broadcast-preview";

function SelectedSource({ preview }: { preview: BroadcastPreview }) {
  const {
    phase,
    setSelectedKey,
    selected,
    previewHeading,
    inputError,
    checkingKey,
    onAir,
    slate,
    switching,
    active,
    requestTake,
    retrySource,
  } = preview;
  if (!selected) return null;
  return (
    <section className={styles.inputPreview} aria-label="Input preview">
      <div className={styles.sectionHead}>
        <h3 ref={previewHeading} tabIndex={-1}>
          Preview · {selected.name}
        </h3>
        <Button size="sm" variant="ghost" onClick={() => setSelectedKey(null)}>
          Close preview
        </Button>
      </div>
      <div className={styles.previewImage}>
        {selected.status === "ready"
          ? selected.name
          : selected.status === "checking"
            ? "Checking source…"
            : "Couldn’t play this source"}
      </div>
      {selected.url && <p className={styles.inputUrl}>{selected.url}</p>}
      {selected.status === "failed" && (
        <form
          className={styles.sourceRetry}
          onSubmit={(e) => {
            e.preventDefault();
            retrySource(selected, String(new FormData(e.currentTarget).get("sourceUrl") ?? ""));
          }}
        >
          <label>
            Source URL
            <input key={selected.key} name="sourceUrl" type="url" required defaultValue={selected.url} />
          </label>
          <p role="alert" className={styles.inputUrl}>
            {inputError || "Check the source link and try again."}
          </p>
          <Button type="submit" disabled={Boolean(checkingKey)}>
            Retry source check
          </Button>
        </form>
      )}
      <Button
        variant="primary"
        disabled={
          !active ||
          phase !== "live" ||
          selected.status !== "ready" ||
          Boolean(switching) ||
          (!slate && selected.name === onAir)
        }
        onClick={() => requestTake(selected)}
      >
        {switching ? "Preparing " + selected.name + "…" : "Put " + selected.name + " on air"}
      </Button>
    </section>
  );
}

export function VideoSources({ preview }: { preview: BroadcastPreview }) {
  const {
    phase,
    sources,
    selectedKey,
    setSelectedKey,
    selected,
    previewTrigger,
    adding,
    setAdding,
    inputName,
    setInputName,
    inputUrl,
    setInputUrl,
    inputError,
    setInputError,
    checkingKey,
    nextSource,
    onAir,
    slate,
    active,
    addInput,
  } = preview;
  return (
    <section className={styles.inputs} aria-label="Video sources">
      <div className={styles.sectionHead}>
        <div>
          <h2>Video sources</h2>
          <p>DJ streams, videos and custom links</p>
        </div>
        <Button
          size="sm"
          onClick={() => {
            setAdding(!adding);
            setInputError("");
          }}
        >
          Add source
        </Button>
      </div>
      {adding && (
        <form
          className={styles.addInput}
          onSubmit={(e) => {
            e.preventDefault();
            addInput();
          }}
        >
          <h3>Add source</h3>
          <div className={styles.inputFields}>
            <label>
              Name
              <input
                autoFocus
                required
                maxLength={80}
                value={inputName}
                onChange={(e) => setInputName(e.target.value)}
                placeholder="Guest DJ"
              />
            </label>
            <label>
              Source URL
              <input
                type="url"
                required
                value={inputUrl}
                onChange={(e) => {
                  setInputUrl(e.target.value);
                  setInputError("");
                }}
                placeholder="YouTube, Twitch, VRCDN or video URL"
                aria-invalid={Boolean(inputError)}
                aria-describedby={inputError ? "input-error" : undefined}
              />
            </label>
          </div>
          {inputError && (
            <p id="input-error" role="alert">
              {inputError}
            </p>
          )}
          <div className={styles.formActions}>
            <Button variant="primary" type="submit" disabled={Boolean(checkingKey)}>
              Add source
            </Button>
            <Button
              type="button"
              onClick={() => {
                setAdding(false);
                setInputError("");
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      <div className={styles.inputLayout} data-preview={Boolean(selected)}>
        <div>
          {sources.map((source) => (
            <div className={styles.source} key={source.key} data-selected={selectedKey === source.key}>
              <div className={styles.avatar}>{source.name.slice(0, 1)}</div>
              <div className={styles.sourceName}>
                <strong>{source.name}</strong>
                <span>
                  {active && !slate && source.name === onAir
                    ? phase === "reconnecting"
                      ? "Last on air"
                      : "On air"
                    : source.time === "Custom"
                      ? "Custom"
                      : source.key === nextSource?.key
                        ? "Next"
                        : "Lineup"}{" "}
                  · {source.provider}
                </span>
              </div>
              <span className={source.status === "ready" ? styles.connection : styles.muted}>
                {source.status === "ready"
                  ? "Live"
                  : source.status === "checking"
                    ? "Checking…"
                    : "Check failed"}
              </span>
              <Button
                variant="secondary"
                onClick={(e) => {
                  previewTrigger.current = e.currentTarget;
                  setSelectedKey(source.key);
                }}
                aria-pressed={selectedKey === source.key}
              >
                Preview
              </Button>
            </div>
          ))}
        </div>

        <SelectedSource preview={preview} />
      </div>
    </section>
  );
}
