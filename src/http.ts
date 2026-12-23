/** 利用者にそのまま見せられるエラー */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null);
  if (typeof body !== "object" || body === null) throw new HttpError(400, "送られた内容を読み取れませんでした");
  return body as Record<string, unknown>;
}
