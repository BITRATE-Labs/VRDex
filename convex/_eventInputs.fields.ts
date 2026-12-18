import { boundedTextFields } from "./_profileSubmissions.text";
export const { requireBoundedText, optionalBoundedText } = boundedTextFields((message) => new Error(message));

export function requireValidTimestamp(input: number, fieldName: string): number {
  if (!Number.isFinite(input)) {
    throw new Error(`${fieldName} must be a valid timestamp.`);
  }

  return input;
}

export function optionalHttpsUrl(input: string | undefined, fieldName: string): string | undefined {
  const value = optionalBoundedText(input, fieldName, 2_048);

  if (value === undefined) {
    return undefined;
  }

  try {
    const url = new URL(value);

    if (url.protocol !== "https:") {
      throw new Error(`${fieldName} must use https.`);
    }

    return url.href;
  } catch (error) {
    if (error instanceof Error && error.message === `${fieldName} must use https.`) {
      throw error;
    }

    throw new Error(`${fieldName} must be a valid URL.`);
  }
}

export function optionalObjectField<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}
