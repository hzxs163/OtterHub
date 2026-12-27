import { app } from "./app";
import { handle } from "hono/cloudflare-pages";

const handler = handle(app);

export const onRequest = async (ctx: any) => {
  const res = await handler(ctx);

  if (
    res.status === 404 &&
    !res.headers.get("content-type")?.includes("application/json")
  ) {
    return ctx.next();
  }

  return res;
};
