// Never serialize raw exceptions: SDK messages and SQL parameters can contain user data.
export function errorFields(error: unknown) {
  const kind =
    error instanceof TypeError
      ? "TypeError"
      : error instanceof RangeError
        ? "RangeError"
        : error instanceof Error
          ? "Error"
          : "unknown";
  const codes = [
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EACCES",
    "ENOENT",
    "ENOSPC",
    "EPIPE",
    "23505",
    "23503",
    "40001",
    "40P01",
    "57014",
    "57P01",
    "UND_ERR_SOCKET",
  ];
  let current = error;
  for (let i = 0; i < 4 && current instanceof Error; i++) {
    if ("code" in current && typeof current.code === "string" && codes.includes(current.code))
      return { kind, code: current.code };
    if (
      current.name === "AbortError" ||
      current.name === "TimeoutError" ||
      current.name === "ZodError"
    )
      return { kind: current.name };
    current = current.cause;
  }
  return { kind };
}

export function serviceLogger(service: string) {
  const level = process.env.LOG_LEVEL ?? "info";
  return {
    disableRequestLogging: true,
    logger: {
      level: ["debug", "info", "warn", "error", "silent"].includes(level) ? level : "info",
      base: { service, pid: process.pid },
      serializers: {
        err: (error: unknown) => {
          const { kind, code } = errorFields(error);
          return { type: kind, message: code ?? kind, stack: "" };
        },
        req: () => ({}),
        res: () => ({}),
      },
      redact: {
        paths: [
          "headers",
          "body",
          "authorization",
          "password",
          "apiKey",
          "secretKey",
          "*.headers",
          "*.body",
          "*.password",
          "*.apiKey",
          "*.secretKey",
        ],
        remove: true,
      },
    },
  };
}
