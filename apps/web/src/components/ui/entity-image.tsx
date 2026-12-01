"use client";

import Image from "next/image";
import { useState, useSyncExternalStore, type ComponentPropsWithoutRef, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { hasVisibleTransparency } from "@/lib/image-transparency";
import { safeImageUrl } from "@/lib/safe-image";

function initialsFor(label: string): string {
  return (
    label
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "VR"
  );
}

const subscribeToHydration = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

function EntityImageContent({
  alt,
  fallback,
  padTransparent,
  ...imageProps
}: Pick<ComponentPropsWithoutRef<typeof Image>, "alt" | "className" | "priority" | "sizes" | "src"> & {
  fallback: ReactNode;
  padTransparent: boolean;
}) {
  const [status, setStatus] = useState<"loading" | "loaded" | "transparent" | "failed">("loading");

  const hydrated = useSyncExternalStore(subscribeToHydration, clientSnapshot, serverSnapshot);
  const showFallback = hydrated && status === "loading";

  if (status === "failed") return fallback;

  return (
    <>
      {showFallback ? <span aria-hidden="true">{fallback}</span> : null}
      <Image
        {...imageProps}
        alt={alt}
        className={cn(imageProps.className, showFallback && "opacity-0", status === "transparent" && "p-[7.5%]")}
        fill
        unoptimized
        onError={() => setStatus("failed")}
        onLoad={event => setStatus(padTransparent && hasVisibleTransparency(event.currentTarget) ? "transparent" : "loaded")}
      />
    </>
  );
}

export function EntityImage({
  alt,
  className,
  fallback,
  imageClassName,
  padTransparent = false,
  label,
  priority,
  sizes,
  src,
  ...props
}: Omit<ComponentPropsWithoutRef<"span">, "children"> & {
  alt?: string;
  className?: string;
  fallback?: ReactNode;
  padTransparent?: boolean;
  imageClassName?: string;
  label: string;
  priority?: boolean;
  sizes?: string;
  src?: string | null;
}) {
  const imageUrl = safeImageUrl(src ?? undefined);
  const fallbackContent = fallback ?? initialsFor(label);

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-surface-strong text-sm font-semibold text-muted",
        className,
      )}
      {...props}
      aria-hidden={alt === "" ? true : props["aria-hidden"]}
    >
      {imageUrl ? (
        <EntityImageContent
          alt={alt ?? label}
          className={cn("object-cover", imageClassName)}
          fallback={fallbackContent}
          key={imageUrl}
          padTransparent={padTransparent}
          priority={priority}
          sizes={sizes}
          src={imageUrl}
        />
      ) : (
        fallbackContent
      )}
    </span>
  );
}
