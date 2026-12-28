export type MediaAsset = {
  assetId: string;
  state: "active" | "deleted";
  source?: "owner_authored" | "community_submitted" | "partner_provided" | "moderator" | "import" | "concierge";
  label?: string;
  caption?: string;
  altText?: string;
  credit?: string;
  creditUrl?: string;
  mimeType: string;
  byteSize: number;
  downloadMimeType?: string;
  downloadByteSize?: number;
  sourcePreserved?: boolean;
  width?: number;
  height?: number;
  gallery: boolean;
  featured: boolean;
  profileImage: boolean;
  primaryLogo: boolean;
  imageUrl?: string;
  downloadUrl?: string;
};

export type MediaProfile = {
  profileId: string;
  profileType: "person" | "community";
  slug: string;
  displayName: string;
  activePublicAssetCount: number;
  assets: MediaAsset[];
};

export type UploadPlacement = "gallery" | "profile_image" | "primary_logo";

export type EditorActions = {
  upload: (
    profileId: string,
    file: File,
    metadata: Pick<MediaAsset, "label" | "caption" | "altText" | "credit" | "creditUrl">,
    onProgress: (value: number) => void,
    placement: UploadPlacement,
    replacesAssetId?: string,
  ) => Promise<void>;
  generate: (profileId: string, source: File | MediaAsset) => Promise<string>;
  replace: (
    profileId: string,
    asset: MediaAsset,
    file: File,
    position: number,
    onProgress: (value: number) => void,
  ) => Promise<string>;
  saveMetadata: (profileId: string, asset: MediaAsset) => Promise<void>;
  reorder: (profileId: string, assetIds: string[]) => Promise<void>;
  feature: (profileId: string, assetId: string | null) => Promise<void>;
  setDeleted: (profileId: string, assetId: string, deleted: boolean) => Promise<void>;
};

export type ActionStatus = {
  kind: "error" | "progress" | "success";
  message: string;
};
