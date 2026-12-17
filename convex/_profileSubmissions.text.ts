export function normalizeProfileInlineText(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

// Profile forms surface actionable Convex errors. Event editors use plain validation errors.
export function boundedTextFields(inputError: (message: string) => Error) {
  function requireBoundedText(input: string, fieldName: string, minLength: number, maxLength: number): string {
    const value = normalizeProfileInlineText(input);

    if (value.length < minLength) {
      throw inputError(`${fieldName} must be at least ${minLength} characters.`);
    }

    if (value.length > maxLength) {
      throw inputError(`${fieldName} must be ${maxLength} characters or fewer.`);
    }

    return value;
  }

  function optionalBoundedText(input: string | undefined, fieldName: string, maxLength: number): string | undefined {
    if (input === undefined) {
      return undefined;
    }

    const value = normalizeProfileInlineText(input);

    if (value.length === 0) {
      return undefined;
    }

    if (value.length > maxLength) {
      throw inputError(`${fieldName} must be ${maxLength} characters or fewer.`);
    }

    return value;
  }
  return { requireBoundedText, optionalBoundedText };
}
