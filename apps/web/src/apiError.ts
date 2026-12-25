/** A request the server answered with an error (`status` 0: it never answered; see offline/net.ts). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
