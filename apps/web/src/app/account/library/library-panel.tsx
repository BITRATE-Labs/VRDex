"use client";

import Link from "next/link";
import { api } from "@convex-generated-api";
import { useConvexAuth, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { layoutChanges, withCovers } from "./library-groups";
import { useEffect } from "react";
import { LibraryWorkspace } from "./library-workspace";
import { LibraryTools } from "./library-tools";
import { LibraryConnect } from "./library-connect";
import { LibraryInputError, MAX_LIBRARY_ITEMS, readEntry, type LibraryLayout } from "./library-data";

export function explainFailure(error: unknown) {
  const code = error instanceof ConvexError ? error.data : null;
  if (code === "LIBRARY_CONFLICT") {
    return "This item changed in another window. Reopen it before saving.";
  }
  if (code === "LIBRARY_FULL") return "The library holds " + MAX_LIBRARY_ITEMS + " items.";
  if (code === "INVALID_LIBRARY_LAYOUT") {
    return "The selection changed or contains a loop. Reopen the outfit to check its pieces.";
  }
  if (code === "INVALID_LIBRARY_ITEM" || error instanceof LibraryInputError) {
    return "Check the item details, image and store link.";
  }
  return "Changes weren’t saved. Check your connection and try again.";
}

async function commit(write: () => Promise<unknown>) {
  try {
    await write();
  } catch (error) {
    throw new Error(explainFailure(error));
  }
}

function OwnedLibrary() {
  const { results, status, loadMore } = usePaginatedQuery(api.itemLibrary.listMine, {}, { initialNumItems: 72 });
  const links = useQuery(api.itemLibrary.listGroups, {});
  const images = usePaginatedQuery(api.itemLibrary.listCovers, {}, { initialNumItems: 16 });
  const saveGroups = useMutation(api.itemLibrary.saveGroups);
  const save = useMutation(api.itemLibrary.save);
  const remove = useMutation(api.itemLibrary.remove);
  const importMissing = useMutation(api.itemLibrary.importMissing);

  // Display the first page with the complete membership graph. Later pages
  // fill in the same shelf without resetting the current search or outfit.
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(72);
  }, [loadMore, status]);
  const { status: imageStatus, loadMore: loadImages } = images;
  useEffect(() => {
    if (imageStatus === "CanLoadMore") loadImages(16);
  }, [imageStatus, loadImages]);
  if (!links || status === "LoadingFirstPage") return <Loading />;
  const loading = status !== "Exhausted" || imageStatus !== "Exhausted";
  const layout = withCovers(links, images.results);
  const saveLayout = (next: LibraryLayout) => commit(() => saveGroups(layoutChanges(layout, next)));

  return (
    <LibraryWorkspace
      items={results}
      loading={loading}
      layout={layout}
      onLayout={saveLayout}
      onSave={(entry, revision, membership) => commit(() => save({ entry: readEntry(entry), revision, membership }))}
      onRemove={({ entry, revision }) => commit(() => remove({ key: entry.key, revision }))}
      tools={loading
        ? <p role="status" className="text-sm text-muted">{status === "Exhausted" ? "Loading covers…" : "Loading more pieces…"}</p>
        : <LibraryTools items={results} layout={layout} saveGroups={saveLayout}
        savePicture={update => commit(() => save(update))}
        write={entries => importMissing({ entries })} />}
    />
  );
}

function Loading() {
  return <p role="status" className="text-sm text-muted">Loading library…</p>;
}

export function LibraryPanel() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const viewer = useQuery(api.accounts.viewer, isAuthenticated ? {} : "skip");
  if (isLoading || (isAuthenticated && viewer === undefined)) return <Loading />;
  if (!isAuthenticated || !viewer) {
    return <Link href="/account" className="underline">Return to account</Link>;
  }
  // Discard drafts and pending imports when the active account changes.
  return (
    <>
      <LibraryConnect key={"connect-" + viewer.user.id} account={viewer.user.id}
        label={viewer.user.email ?? viewer.user.name ?? "Your account"} />
      <OwnedLibrary key={viewer.user.id} />
    </>
  );
}
