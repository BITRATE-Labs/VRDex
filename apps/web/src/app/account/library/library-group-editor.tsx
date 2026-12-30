import { ImagePlus, Trash2, Undo2, Ungroup, X } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { LibraryArtwork } from "./library-artwork";
import { makeLibraryThumbnail, pictureErrorMessage } from "./library-thumbnail";
import type { LibraryGroup, LibraryItem } from "./library-data";
import { groupPickerChoices, LibraryGroupPicker } from "./library-group-picker";

type Props = {
  draft: LibraryGroup;
  parent?: LibraryGroup;
  groups: LibraryGroup[];
  items: LibraryItem[];
  onSave: (group: LibraryGroup) => Promise<void>;
  onUngroup?: () => Promise<void>;
  onClose: () => void;
};

function useGroupDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    // Leave the picker visible instead of summoning the touch keyboard on open.
    if (window.matchMedia("(pointer: fine)").matches) {
      node.querySelector<HTMLInputElement>("[data-group-name]")?.select();
    }
    return () => node.close();
  }, []);
  return dialog;
}

type Prompt = "ungroup" | "discard";

function GroupConfirmation({ name, action, busy, cancel, accept }: {
  name: string;
  action: Prompt;
  busy: boolean;
  cancel: () => void;
  accept: () => void;
}) {
  const dialog = useGroupDialog();
  const id = useId();
  const ungroup = action === "ungroup";
  return (
    <dialog ref={dialog} aria-labelledby={id} aria-describedby={ungroup ? id + "-details" : undefined}
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-panel border border-border bg-surface-strong p-5 text-foreground shadow-panel backdrop:bg-black/65"
      onCancel={event => {
        event.stopPropagation();
        event.preventDefault();
        if (!busy) cancel();
      }}>
      <h2 className="text-xl font-semibold wrap-anywhere" id={id}>
        {ungroup ? <>Ungroup “{name}”?</> : "Discard changes?"}
      </h2>
      {ungroup && (
        <p id={id + "-details"} className="mt-2 text-sm text-muted">
          All pieces and nested groups stay in your library.
        </p>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button disabled={busy} type="button" onClick={cancel}>{ungroup ? "Cancel" : "Keep editing"}</Button>
        <Button disabled={busy} type="button" onClick={accept} variant="danger">
          {busy ? "Ungrouping…" : ungroup ? "Ungroup" : "Discard changes"}
        </Button>
      </div>
    </dialog>
  );
}

type GroupDetailsProps = {
  group: LibraryGroup;
  resize: (busy: boolean) => void;
  resizing: boolean;
  update: (changes: Partial<Pick<LibraryGroup, "cover" | "title">>) => void;
};

function GroupDetails({ group, resize, resizing, update }: GroupDetailsProps) {
  const fileId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [removed, setRemoved] = useState<string>();
  const [error, setError] = useState("");
  const { key, title, cover } = group;

  async function choose(files: FileList | null) {
    if (!files?.length || resizing) return;
    if (files.length > 1) {
      setError("Drop one image at a time.");
      return;
    }
    resize(true);
    setError("");
    try {
      const next = await makeLibraryThumbnail(files[0], "cover");
      update({ cover: next });
      setRemoved(undefined);
    } catch (cause) {
      setError(pictureErrorMessage(cause));
    } finally {
      resize(false);
    }
  }

  function toggleImage() {
    setRemoved(cover);
    update({ cover: removed });
    setError("");
  }

  return (
    <div className="mb-2 grid min-w-0 shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-4 sm:px-6 min-[560px]:[@media(max-height:32rem)]:grid-cols-[auto_minmax(0,1fr)_auto]"
      onDragOver={event => {
        event.preventDefault();
        setDragging(!resizing && event.dataTransfer.types.includes("Files"));
      }}
      onDragLeave={event => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDragging(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        void choose(event.dataTransfer.files);
      }}>
      <input hidden ref={fileInput} type="file" id={fileId} aria-label="Outfit image" disabled={resizing}
        accept="image/png,image/jpeg,image/webp" onChange={event => {
          void choose(event.currentTarget.files);
          event.currentTarget.value = "";
        }} />
      <label htmlFor={fileId} title="Choose or drop an outfit image" data-dragging={dragging}
        className="row-span-2 grid aspect-[4/5] w-16 cursor-pointer place-items-center overflow-hidden rounded-control border border-dashed border-border-strong bg-canvas-muted text-muted hover:border-accent hover:text-accent data-[dragging=true]:border-accent data-[dragging=true]:bg-accent-muted data-[dragging=true]:text-accent sm:w-20 min-[560px]:[@media(max-height:32rem)]:row-auto min-[560px]:[@media(max-height:32rem)]:w-10">
        {cover && !dragging ? (
          <LibraryArtwork entry={{ key, title, category: "Outfit", thumbnail: cover }}
            className="size-full" />
        ) : <ImagePlus aria-hidden="true" className="size-6" />}
      </label>
      <Field className="flex items-center gap-2">
        Name
        <Input data-group-name className="flex-1 text-base sm:text-sm" required maxLength={120} pattern=".*\S.*"
          value={title} onChange={event => update({ title: event.target.value })} />
      </Field>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Button type="button" size="sm" className="px-2" aria-label={cover ? "Replace outfit image" : "Add outfit image"}
          aria-disabled={resizing} onClick={() => fileInput.current?.click()}>
          <span role="status">{resizing ? "Resizing…" : cover ? "Replace image" : "Add image"}</span>
        </Button>
        {(cover || removed) && (
          <Button type="button" size="sm" variant="ghost" className="px-2" disabled={resizing}
            aria-label={removed ? "Undo image removal" : "Remove outfit image"} onClick={toggleImage}>
            {removed ? <Undo2 aria-hidden="true" className="size-4" /> : <Trash2 aria-hidden="true" className="size-4" />}
            <span className="hidden min-[365px]:inline">{removed ? "Undo" : "Remove"}</span>
          </Button>
        )}
      </div>
      {error && <p role="alert" className="col-span-full text-sm text-danger">{error}</p>}
    </div>
  );
}

// The first keys form the fallback cover. Rechecking an existing piece restores its position.
function toggleKey(original: string[], current: string[], key: string) {
  if (current.includes(key)) return current.filter(value => value !== key);
  if (!original.includes(key)) return [...current, key];
  return [
    ...original.filter(value => value === key || current.includes(value)),
    ...current.filter(value => !original.includes(value)),
  ];
}

export function LibraryGroupEditor({ draft, parent, groups, items, onSave, onUngroup, onClose }: Props) {
  const modal = useGroupDialog();
  const titleId = useId();
  const [group, setGroup] = useState(draft);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [saving, setSaving] = useState(false);
  const [resizing, setResizing] = useState(false);
  const busy = saving || resizing;
  const [error, setError] = useState("");
  const editing = Boolean(onUngroup);
  const kind = parent ? "group" : "outfit";
  const catalog = useMemo(() => groupPickerChoices(groups, items, draft.key, parent), [groups, items, draft.key, parent]);

  function toggle(field: "items" | "groups", key: string) {
    setGroup(previous => ({ ...previous, [field]: toggleKey(draft[field], previous[field], key) }));
  }

  function dismiss() {
    if (busy) return;
    if (JSON.stringify(group) !== JSON.stringify(draft)) setPrompt("discard");
    else onClose();
  }

  async function commit(operation: () => Promise<void>) {
    if (busy) return;
    setSaving(true);
    setError("");
    try {
      await operation();
      onClose();
    } catch (cause) {
      setPrompt(null);
      setSaving(false);
      setError(cause instanceof Error ? cause.message : "Couldn’t save changes. Try again.");
    }
  }

  function save() {
    if (prompt) return;
    if (group.groups.some(key => catalog.forbidden.has(key))) {
      setError("The groups have changed. Reopen this outfit to check its contents.");
      return;
    }
    void commit(() => onSave({ ...group, title: group.title.trim() }));
  }

  return (
    <dialog ref={modal} aria-labelledby={titleId}
      className="m-auto max-h-dvh w-full max-w-3xl overflow-hidden border border-border bg-background text-foreground shadow-panel backdrop:bg-black/65 sm:w-[calc(100%-2rem)] sm:rounded-panel"
      onCancel={event => { event.preventDefault(); dismiss(); }}>
      <form autoComplete="off" className="flex h-[min(46rem,calc(100dvh-2px))] flex-col sm:[@media(min-height:32rem)]:h-[min(46rem,calc(100dvh-2rem))]"
        onSubmit={event => { event.preventDefault(); save(); }}>
        <div inert={saving} className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [@media(max-height:32rem)]:block">
          <div className="flex items-center gap-3 px-4 py-2 sm:px-6 [@media(max-height:32rem)]:py-0">
            <h2 id={titleId} className="shrink-0 text-xl font-semibold">{editing ? "Edit" : "New"} {kind}</h2>
            {parent && <span className="truncate text-sm text-muted">in {parent.title}</span>}
            <Button className="ml-auto shrink-0" aria-label="Close" variant="ghost" size="sm" type="button" onClick={dismiss} disabled={busy}>
              <X className="size-5" aria-hidden="true" />
            </Button>
          </div>
          <GroupDetails group={group} resizing={resizing} resize={setResizing}
            update={changes => setGroup(previous => ({ ...previous, ...changes }))} />
          <LibraryGroupPicker catalog={catalog} group={group} parent={editing ? undefined : parent} toggle={toggle} />
        </div>
        <div className="grid gap-2 border-t border-border px-3 py-3 sm:px-6 [@media(max-height:32rem)]:py-1">
          {error && <Notice variant="error" role="alert">{error}</Notice>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {onUngroup && (
              <Button type="button" variant="ghost" aria-label="Ungroup" className="mr-auto px-2"
                disabled={busy} onClick={() => setPrompt("ungroup")}>
                <Ungroup className="size-4" aria-hidden="true" />
                <span className="hidden min-[380px]:inline">Ungroup</span>
              </Button>
            )}
            <Button type="button" disabled={busy} variant="ghost" onClick={dismiss}>Cancel</Button>
            <Button type="submit" disabled={busy} variant="primary">
              {saving && !prompt ? "Saving…" : editing ? "Save changes" : "Create " + kind}
            </Button>
          </div>
        </div>
      </form>
      {prompt && (
        <GroupConfirmation action={prompt} name={draft.title} busy={busy} cancel={() => setPrompt(null)}
          accept={() => prompt === "ungroup" && onUngroup ? void commit(onUngroup) : onClose()} />
      )}
    </dialog>
  );
}
