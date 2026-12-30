import Image from "next/image";
import { useState } from "react";

import { cn } from "@/lib/cn";
import type { LibraryEntry } from "./library-data";
import { isLibraryThumbnail } from "./library-thumbnail";

// Solid swatches and flat garment sketches keep items without a photo recognizable.
const swatches = [
  ["#213953", "#9fc8ed"],
  ["#483344", "#ecb9c5"],
  ["#33334f", "#c1b7ed"],
  ["#1e4140", "#8ed6c3"],
  ["#47382d", "#ecc499"],
  ["#303f36", "#b5d496"],
] as const;

function swatchFor(key: string) {
  let hash = 0;
  for (const character of key) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return swatches[hash % swatches.length];
}

const sketches = {
  jacket: (
    <>
      <path d="M64 26Q64 14 80 14T96 26L112 34 127 88 111 94 98 57 101 104H59L62 57 49 94 33 88 48 34Z" />
      <path d="M65 26L80 42 95 26M80 42V104M60 97H100M36 81L51 87M109 87L124 81M63 85L73 71M97 85L87 71M70 34V55M90 34V55" />
    </>
  ),
  skirt: (
    <>
      <path d="M55 28Q80 32 105 28L106 39 125 88Q80 101 35 88L54 39Z" />
      <path d="M54 39Q80 43 106 39M64 41L53 92M75 41L72 94M85 41L88 94M96 41L107 92M40 81Q80 92 120 81" />
    </>
  ),
  trousers: (
    <>
      <path d="M52 17H108L116 104H86L80 53 74 104H44Z" />
      <path d="M52 26H108M53 43Q66 39 66 26M107 43Q94 39 94 26M81 26V46M46 96H74M86 96H114" />
    </>
  ),
  cap: (
    <>
      <path d="M40 75V60A40 40 0 0 1 120 60V75Q80 65 40 75Z" />
      <path d="M40 75Q80 65 120 75L130 89Q132 96 120 96Q80 87 40 96Q28 96 30 89Z" />
      <path fill="none" d="M64 69Q62 34 80 20Q98 34 96 69" />
      <circle cx="80" cy="19" r="4" />
    </>
  ),
  glasses: (
    <>
      <path d="M22 41Q47 36 75 43V55Q72 81 51 81Q30 81 28 60L22 49ZM138 41Q113 36 85 43V55Q88 81 109 81Q130 81 132 60L138 49Z" />
      <path d="M75 46Q80 43 85 46V53Q80 50 75 53ZM39 60L50 49M48 61L54 55M98 60L109 49M107 61L113 55" />
    </>
  ),
  shoes: (
    <>
      <path d="M36 41L73 33 84 60 104 71 118 73Q128 76 128 89V93H33V76L38 67Z" />
      <path d="M34 83H127M39 51L76 43M71 57L83 51M78 64L89 60M88 70L96 65M36 69Q54 69 57 82" />
      <circle cx="56" cy="61" r="5" />
    </>
  ),
  accessory: (
    <>
      <path d="M62 39V32A18 18 0 0 1 98 32V39M42 38H118L124 98H36Z" />
      <path d="M42 39L49 64Q80 72 111 64L118 39M40 90H120" />
      <rect x="72" y="60" width="16" height="16" rx="3" />
    </>
  ),
  hair: (
    <>
      <path d="M46 50Q48 16 80 16T114 50Q114 88 124 96L98 103 90 78H70L62 103 36 96Q46 88 46 50Z" />
      <path d="M57 56Q58 82 80 88Q102 82 103 56M58 57Q79 50 84 30Q90 52 107 59M54 49Q58 29 73 26M52 94Q57 85 55 72M108 94Q103 85 105 72" />
    </>
  ),
  shirt: (
    <>
      <path d="M65 21Q80 32 95 21L114 29 129 54 111 65 103 55V99H57V55L49 65 31 54 46 29Z" />
      <path d="M62 23Q80 48 98 23M57 92H103M35 48L53 59M107 59L125 48M86 49H98V60L92 63 86 60Z" />
    </>
  ),
  jewel: (
    <>
      <path d="M34 51L54 28H106L126 51L80 99Z" />
      <path d="M34 51H126M54 28L64 51L80 99L96 51L106 28M64 51L80 28L96 51" />
    </>
  ),
  dress: (
    <>
      <path d="M58 18H68Q80 44 92 18H102Q96 32 104 42L96 55Q99 68 122 95Q80 110 38 95Q61 68 64 55L56 42Q64 32 58 18Z" />
      <path d="M63 50H97M63 56H97M72 57L57 100M88 57L103 100M44 88Q80 101 116 88" />
    </>
  ),
  headphones: (
    <>
      <path d="M36 68V59A44 44 0 0 1 124 59V68H112V59A32 32 0 0 0 48 59V68Z" />
      <rect x="29" y="59" width="27" height="37" rx="11" />
      <rect x="104" y="59" width="27" height="37" rx="11" />
      <path d="M42 59V96M118 59V96" />
    </>
  ),
  palette: (
    <>
      <rect x="59" y="60" width="65" height="26" rx="5" />
      <path d="M83 60V86M104 60V86" />
      <g transform="rotate(-39 59 73)">
        <rect x="46" y="60" width="82" height="26" rx="5" />
        <path d="M75 60V86M101 60V86" />
      </g>
      <rect x="46" y="14" width="26" height="72" rx="5" />
      <path d="M46 36H72M46 58H72" />
      <circle cx="59" cy="73" r="3" fill="none" />
    </>
  ),
  box: (
    <>
      <path d="M80 16L122 37V83L80 104 38 83V37Z" />
      <path d="M38 37L80 58 122 37M80 58V104M59 27L101 48V65L110 61V43L68 22M48 68L63 76M48 76L57 81" />
    </>
  ),
};

function sketchFor(label: string) {
  if (/palette|swatches|appearance|\bprint\b/i.test(label)) return sketches.palette;
  if (/headphones|earphones|headset/i.test(label)) return sketches.headphones;
  if (/dress|gown/i.test(label)) return sketches.dress;
  if (/jewel|necklace|earring|hoops|bangle|bracelet|kandi|crystal|pendant|ring\b/i.test(label)) return sketches.jewel;
  if (/hood|jacket|coat|sweatshirt|outerwear/i.test(label)) return sketches.jacket;
  if (/skirt/i.test(label)) return sketches.skirt;
  if (/trouser|jeans|pants|shorts|bottom/i.test(label)) return sketches.trousers;
  if (/\b(hats?|caps?|beanies?)\b|headwear/i.test(label)) return sketches.cap;
  if (/glasses|eyewear|shades/i.test(label)) return sketches.glasses;
  if (/boot|shoe|sneaker|footwear|heel/i.test(label)) return sketches.shoes;
  if (/hair|wig/i.test(label)) return sketches.hair;
  if (/bag|purse|accessor/i.test(label)) return sketches.accessory;
  if (/outfit|shirt|sweater|top|wear|clothes|clothing|garment|apparel/i.test(label)) return sketches.shirt;
  return sketches.box;
}

// Carry a flat studio background through the unused part of a rectangular tile.
// Keep transparent or mixed edges on the normal theme surface.
function extendBackground(image: HTMLImageElement) {
  const { naturalWidth: w, naturalHeight: h, clientWidth, clientHeight } = image;
  image.style.backgroundColor = "";
  if (!w || !h || Math.abs(clientWidth - clientHeight * w / h) < 2) return;
  const sample = document.createElement("canvas");
  sample.width = 4;
  sample.height = 1;
  const context = sample.getContext("2d");
  if (!context) return;
  const corners = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]];
  corners.forEach(([x, y], index) => context.drawImage(image, x, y, 1, 1, index, 0, 1, 1));
  const pixels = context.getImageData(0, 0, 4, 1).data;
  if (pixels[3] === 255 && pixels.every((value, i) => Math.abs(value - pixels[i % 4]) <= 4)) {
    image.style.backgroundColor = "rgb(" + pixels.slice(0, 3).join(" ") + ")";
  }
}

export function LibraryArtwork({ entry, className }: {
  entry: Pick<LibraryEntry, "key" | "category" | "title" | "thumbnail">;
  className?: string;
}) {
  const [failed, setFailed] = useState("");
  const [background, fill] = swatchFor(entry.key);
  const photo = entry.thumbnail !== failed && isLibraryThumbnail(entry.thumbnail, "cover");

  return (
    <span aria-hidden="true" className={cn("relative block overflow-hidden bg-canvas-muted", className)}>
      {photo ? (
        <Image alt="" className="object-contain" fill unoptimized src={entry.thumbnail}
          onLoad={event => extendBackground(event.currentTarget)} onError={() => setFailed(entry.thumbnail)} />
      ) : (
        <svg className="absolute inset-0 size-full" viewBox="0 0 160 120" style={{ backgroundColor: background }}
          fill={fill} stroke={background} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round">
          {sketchFor(entry.title + " " + entry.category)}
        </svg>
      )}
    </span>
  );
}
