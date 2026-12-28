import assert from "node:assert/strict";

export function nonEmpty(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function envFlag(name: string) {
  const value = process.env[name]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

export function requiredValue(args: string[], index: number, name: string) {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} requires a value.`);
  }
  return value;
}

function checkedValue(args: string[], index: number, name: string) {
  const value = args[index + 1];
  assert(value !== undefined && !value.startsWith("--"), `${name} requires a value.`);
  return value;
}

type SetValue = (value: string) => void;
type SmokeArguments = {
  flags?: Record<string, () => void>;
  values: Record<string, SetValue>;
  readValue?: typeof requiredValue;
  mode?: (value: "hosted-http" | "local-stdio") => void;
};

export function applySmokeArguments(argv: string[], {
  flags = {}, values, readValue = checkedValue, mode,
}: SmokeArguments) {
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--") continue;
    if (name === "--mode" && mode) {
      const value = argv[++index];
      assert(value === "hosted-http" || value === "local-stdio", "--mode must be hosted-http or local-stdio.");
      mode(value);
    } else if (Object.hasOwn(flags, name)) {
      flags[name]();
    } else if (Object.hasOwn(values, name)) {
      values[name](readValue(argv, index, name));
      index += 1;
    } else {
      throw new Error(`Unknown option: ${name}`);
    }
  }
}

export function hostedDataFlags(options: { hostedDataPublicReads: boolean }) {
  const enable = () => { options.hostedDataPublicReads = true; };
  return { "--hosted-data": enable, "--hosted-data-public-reads": enable };
}

export function hostedSearchValues(
  options: { hostedSearch: HostedSearchArgs; hostedUrl?: string },
  parseLimit = parseHostedSearchLimit,
) {
  return {
    "--hosted-limit": (value: string) => { options.hostedSearch.limit = parseLimit(value); },
    "--hosted-query": (value: string) => { options.hostedSearch.query = value.trim(); },
    "--hosted-type": (value: string) => { options.hostedSearch.type = parseHostedSearchType(value); },
    "--hosted-url": (value: string) => { options.hostedUrl = value; },
  };
}

export type HostedSearchType = "all" | "community" | "event" | "person" | "profile" | "world";

export type HostedSearchArgs = {
  limit: number;
  query: string;
  type: HostedSearchType;
};

const hostedSearchTypes = new Set<HostedSearchType>(["all", "community", "event", "person", "profile", "world"]);

export function parseHostedSearchType(value: string | undefined): HostedSearchType {
  const normalized = nonEmpty(value) ?? "all";

  assert(
    hostedSearchTypes.has(normalized as HostedSearchType),
    `Hosted search type must be one of ${[...hostedSearchTypes].join(", ")}.`,
  );

  return normalized as HostedSearchType;
}

export function parseHostedSearchLimit(value: string | undefined) {
  const normalized = nonEmpty(value) ?? "1";
  const parsed = Number.parseInt(normalized, 10);

  assert(Number.isSafeInteger(parsed), "Hosted search limit must be an integer.");
  assert(parsed >= 1 && parsed <= 50, "Hosted search limit must be between 1 and 50.");

  return parsed;
}

type HostedAuthOptions = {
  hostedOAuthToken?: string;
  hostedOAuthClientId?: string;
  hostedOAuthClientSecret?: string;
};

export function hostedAuthValues(options: HostedAuthOptions) {
  return {
    "--oauth-token": (value: string) => { options.hostedOAuthToken = nonEmpty(value); },
    "--oauth-client-id": (value: string) => { options.hostedOAuthClientId = value.trim(); },
    "--oauth-client-secret-env": (envName: string) => {
      const secret = nonEmpty(process.env[envName]);
      assert.ok(secret, `--oauth-client-secret-env ${envName} did not resolve to a non-empty environment variable.`);
      options.hostedOAuthClientSecret = secret;
    },
  };
}

export function redactSensitiveOutput(text: string, options: HostedAuthOptions) {
  let redacted = text.replace(/Authorization:\s*Bearer\s+[^\s"'\\]+/gi, "Authorization: Bearer [REDACTED]");

  if (options.hostedOAuthToken !== undefined) {
    redacted = redacted.replaceAll(options.hostedOAuthToken, "[REDACTED]");
  }
  if (options.hostedOAuthClientSecret !== undefined) {
    redacted = redacted.replaceAll(options.hostedOAuthClientSecret, "[REDACTED_CLIENT_SECRET]");
  }

  return redacted;
}

export function readinessOptions(argv: string[], envName: string) {
  const options = { requireReady: envFlag(envName) };
  applySmokeArguments(argv, {
    flags: { "--require-ready": () => { options.requireReady = true; } },
    values: {},
  });
  return options;
}
