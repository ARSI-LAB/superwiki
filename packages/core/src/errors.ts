/** Stable categories for callers that need to choose a recovery action. */
export class SuperWikiError extends Error {
  constructor(
    readonly code: 'INVALID_ARGUMENT' | 'PROJECT_NOT_JOINED' | 'DEPENDENCY_MISSING',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
