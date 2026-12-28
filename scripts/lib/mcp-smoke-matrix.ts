export type ManualStatus = "fail" | "not_applicable" | "pass" | "pending";
export type HostedReadinessStatus = "fail" | "pass" | "pending";
export type SmokeSurface =
  | "hosted_http_anonymous"
  | "hosted_http_diagnostic"
  | "hosted_http_oauth"
  | "local_stdio";

export type SmokeCheck = {
  environment?: string;
  id: string;
  lastRunAt?: string;
  manualEvidence?: string;
  manualStatus: ManualStatus;
  notes?: string;
  repoEvidence?: string;
  requiredForExternalReadiness: boolean;
  surface: SmokeSurface;
};

export type ClientEntry = {
  checks: SmokeCheck[];
  id: string;
  name: string;
};

export type HostedReadinessCheck = {
  environment?: string;
  evidence?: string;
  id: string;
  lastRunAt?: string;
  notes?: string;
  requiredForExternalReadiness: boolean;
  status: HostedReadinessStatus;
};

export type SmokeMatrix = {
  clients: ClientEntry[];
  hostedReadiness?: {
    checks: HostedReadinessCheck[];
  };
  lastReviewed: string;
  readinessMode: string;
  schemaVersion: 1;
  targetEnvironment: string | null;
};

export const hostedEvidenceTargetPattern = /\b(same-branch|production-like|staging|production)\b/i;
export const pendingHostedEvidencePattern = /\b(pending|need|needs|lack|lacks|skipped|unavailable|not deployed|without data-backed)\b/i;
export const sensitiveEvidencePattern =
  /\b(authorization\s*:\s*bearer|bearer\s+[a-z0-9._~+/-]{12,}|client_secret\s*[=:]|vrdex_(?:api|mcp)?_?token\s*[=:]|secret\s*[=:]\s*[a-z0-9._~+/-]{12,}|eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,})\b/i;
export const hostedDataBackedEvidenceTerms = ["vrdex_search", "search", "fetch"];
export const requiredHostedReadinessChecks = new Map<string, string>([
  ["hosted-data-backed-anonymous-read", "data-backed anonymous hosted MCP public read"],
  ["hosted-dynamic-client-registration", "hosted OAuth Dynamic Client Registration"],
  ["hosted-client-id-metadata-document", "hosted OAuth Client ID Metadata Document"],
]);

export const minimumLaunchClientsBySurface = new Map<SmokeSurface, number>([
  ["local_stdio", 2],
  ["hosted_http_anonymous", 2],
  ["hosted_http_oauth", 1],
]);
